#!/bin/bash
set -uo pipefail
N=mongocopytest; IMG=mongo-copy-test # docker build -t mongo-copy-test .
MINIO=$(docker image ls --format '{{.ID}} {{.Repository}}' | awk '/quay.io\/minio\/minio/{print $1; exit}')
clean() { docker rm -f $N-s3 $N-old $N-new $N-re $N-bad >/dev/null 2>&1; docker volume rm $N-new $N-re $N-bad >/dev/null 2>&1; docker network rm $N >/dev/null 2>&1; }
clean; [ "${KEEP:-}" ] || trap clean EXIT
docker network create $N >/dev/null
PW='p"w\x '"$(openssl rand -hex 8)"; SECRET=$(openssl rand -hex 20); KEY=$(openssl rand -base64 48 | tr -d '\n')
docker run -d --name $N-s3 --network $N --memory 512m -e MINIO_ROOT_USER=copyuser -e MINIO_ROOT_PASSWORD="$SECRET" --entrypoint sh $MINIO -c 'mkdir -p /data/copies && minio server /data' >/dev/null
app() { # app <name> <env...>
  local n=$1; shift
  docker run -d --name $N-$n --hostname $n --network $N --memory 2g -e COPY_LOAD_WAIT=3 -v $N-$n:/data -e MONGO_KEY="$KEY" -e MONGO_ROOT_PASSWORD="$PW" -e MONGO_MEMBER_HOST=shop-db-service \
   -e COPY_ENDPOINT=http://$N-s3:9000 -e COPY_REGION=us-east-1 -e COPY_BUCKET=copies -e COPY_KEY_ID=copyuser -e COPY_KEY_SECRET="$SECRET" "$@" $IMG >/dev/null; }
sh_() { docker exec -i -e PW="$PW" $N-$1 mongosh --quiet --host 127.0.0.1 --norc --eval 'db.getSiblingDB("admin").auth("root",process.env.PW);'"$2" 2>&1 | tail -${3:-1}; }
wait_() { for i in $(seq 1 180); do docker logs $N-$1 2>&1 | grep -qE "$2" && return 0; sleep 1; done; echo "TIMEOUT $1: $2"; docker logs $N-$1 2>&1 | grep -E 'trial-entry|mongo-copy|curl|Failed' | tail; return 1; }
# the old server: no backup of its own
docker run -d --name $N-old --hostname old --network $N --memory 2g -e MONGO_KEY="$KEY" -e MONGO_ROOT_PASSWORD="$PW" -e MONGO_MEMBER_HOST=old-db $IMG >/dev/null
wait_ old 'trial-entrypoint: ready' || exit 1
sh_ old 'const s=db.getSiblingDB("school"); for(let b=0;b<200;b++){s.pupils.insertMany([...Array(1000).keys()].map(i=>({n:b*1000+i,name:"Zoë "+i,t:"x".repeat(400),at:new Date(1e12+i),d:NumberDecimal("1.10"),l:Long("9007199254740993")})))};
 s.pupils.createIndex({n:1},{unique:true}); s.pupils.createIndex({name:"text"}); s.createCollection("log",{capped:true,size:100000}); s.log.insertOne({a:1}); s.createView("some","pupils",[{$match:{n:{$lt:5}}}]);
 s.createCollection("rules",{validator:{a:{$gt:0}}});
 db.getSiblingDB("admin").createRole({role:"reader2",privileges:[{resource:{db:"school",collection:""},actions:["find"]}],roles:[]});
 s.createUser({user:"backend",pwd:"back-pw",roles:["readWrite"]}); db.getSiblingDB("admin").createUser({user:"report",pwd:"rep-pw",roles:["reader2"]}); "seeded"'
FP='const s=db.getSiblingDB("school"); JSON.stringify([s.runCommand({dbHash:1}).collections, s.pupils.countDocuments({}), s.pupils.getIndexes().map(i=>i.name).sort(), s.log.isCapped(), s.some.countDocuments({}), s.getCollectionInfos({name:"rules"})[0].options.validator, s.getUsers().users.map(u=>u.user), db.getSiblingDB("admin").getUsers().users.map(u=>u.user).sort()])'
A=$(sh_ old "$FP")
E="-e COPY_ENDPOINT=http://$N-s3:9000 -e COPY_REGION=us-east-1 -e COPY_BUCKET=copies -e COPY_KEY_ID=copyuser"
t=$(date +%s); docker exec -e MONGO_ROOT_USER=root $E -e COPY_KEY_SECRET="$SECRET" $N-old copy.sh save move; echo "save took $(( $(date +%s)-t )) s"
echo "== 1 new app loads the copy"; t=$(date +%s); app new -e COPY_LOAD=move; wait_ new 'trial-entrypoint: ready' && echo "ready after $(( $(date +%s)-t )) s"
sums() { docker logs $N-new 2>&1 | grep 'mongo-copy: sum'; }; O=$(docker exec -e MONGO_ROOT_USER=root $N-old copy.sh sums)
[ -n "$O" ] && [ "$O" = "$(sums)" ] && echo "SAME sums: $O" || { echo "SUMS DIFFERENT"; echo "$O"; sums; }
B=$(sh_ new "$FP"); [ "$A" = "$B" ] && echo "SAME content, indexes, view, rules, users" || { echo DIFFERENT; echo "$A"; echo "$B"; }
docker exec $N-new mongosh --quiet "mongodb://backend:back-pw@shop-db-service:27017/school?replicaSet=rs0" --eval 'db.pupils.insertOne({n:-1}); "customer user writes: "+db.pupils.countDocuments({n:-1})' 2>&1 | tail -1
docker exec $N-new mongosh --quiet "mongodb://report:rep-pw@shop-db-service:27017/school?replicaSet=rs0&authSource=admin" --eval '"own role reads: "+db.pupils.countDocuments({n:1}); ' 2>&1 | tail -1
echo "== 2 first daily and monthly copy"; wait_ new 'saved month-'; docker logs $N-new 2>&1 | grep mongo-copy
echo "== the app reaches itself directly: $(docker exec $N-new getent hosts shop-db-service)"
echo "== a stop with a busy client"
docker exec -d -e PW="$PW" $N-new mongosh --quiet "mongodb://backend:back-pw@shop-db-service:27017/school?replicaSet=rs0" --eval 'for(let i=0;i<100000;i++) db.busy.insertOne({i})'
sleep 3; t=$(date +%s%N); docker stop -t 60 $N-new >/dev/null; echo "stopped in $(( ($(date +%s%N)-t)/1000000 )) ms"; docker start $N-new >/dev/null; sleep 12
echo "unclean starts: $(docker logs $N-new 2>&1 | grep -c 'Detected unclean shutdown')"; sh_ new 'const c=db.getSiblingDB("school").busy; "busy rows "+(c.countDocuments({})>0); c.drop()' >/dev/null
echo "== 3 restart keeps data and does not load again"; docker restart -t 60 $N-new >/dev/null; sleep 12; docker logs --since 13s $N-new 2>&1 | grep -E 'trial-entrypoint: (ready|disk|first)|mongo-copy'; docker exec $N-new sh -c 'echo "environment of mongod readable: $(gosu mongodb cat /proc/1/environ | tr "\0" "\n" | grep -c =) lines"'; sh_ new '"after restart: "+db.getSiblingDB("school").pupils.countDocuments({})'
echo "== 4 a copy taken while clients write, restored on a new disk"
docker exec -d -e PW="$PW" $N-new mongosh --quiet --host 127.0.0.1 --eval 'db.getSiblingDB("admin").auth("root",process.env.PW); const w=db.getSiblingDB("school").live; for(let i=0;i<4000;i++) w.insertOne({i})'
sleep 2; docker exec $N-new sh -c 'rm /data/.copy-day'; docker exec -e MONGO_ROOT_USER=root $N-new copy.sh save again; sleep 8
sh_ new 'const c=db.getSiblingDB("school").live; "written in all: "+c.countDocuments({})'
app re -e COPY_LOAD=again; wait_ re 'trial-entrypoint: ready'; sh_ re 'const c=db.getSiblingDB("school").live; const n=c.countDocuments({}); "in the copy: "+n+", without a gap: "+(n>0 && c.countDocuments({i:{$lt:n}})===n)'
for i in $(seq 1 60); do [ "$(sh_ new 'db.getSiblingDB("school").live.countDocuments({})')" = 4000 ] && break; sleep 1; done # the writer has ended
for c in new re; do sh_ $c 'db.getSiblingDB("school").live.drop()' >/dev/null; done; X=$(sh_ new "$FP"); Y=$(sh_ re "$FP"); [ "$X" = "$Y" ] && echo "SAME as the running one" || { echo DIFFERENT; echo "$X"; echo "$Y"; }
echo "== 4b an extra copy on request, loaded from another folder"
docker rm -f $N-re >/dev/null; docker volume rm $N-re >/dev/null; docker rm -f $N-new >/dev/null
app new -e COPY_NOW=extra; wait_ new 'mongo-copy: sum'; docker logs $N-new 2>&1 | grep -E 'saved extra|mongo-copy: sum'
app re -e COPY_LOAD=extra -e COPY_LOAD_PREFIX=mongo -e COPY_PREFIX=other; wait_ re 'saved month-'; docker logs $N-re 2>&1 | grep -E 'loaded|saved|mongo-copy: sum'
[ "$(docker logs $N-new 2>&1 | grep 'mongo-copy: sum')" = "$(docker logs $N-re 2>&1 | grep 'mongo-copy: sum')" ] && echo "SAME sums" || echo "SUMS DIFFERENT"
echo "folders: $(docker exec $N-s3 ls /data/copies | tr '\n' ' ')"
docker restart -t 60 $N-new >/dev/null; sleep 12; echo "extra copies after a restart: $(docker logs $N-new 2>&1 | grep -c 'saved extra')"
echo "== 5 a copy that is not there: never ready, never saved"; app bad -e COPY_LOAD=nothing; wait_ bad 'NOT ready'; docker restart -t 60 $N-bad >/dev/null; sleep 12; docker logs $N-bad 2>&1 | grep -E 'NOT ready|FAILED|saved'
echo "== 5b the log: $(docker logs $N-new 2>&1 | wc -l) lines, of these informational ones of mongod: $(docker logs $N-new 2>&1 | grep -c '"s":"I"'), repeated verdicts: $(docker logs $N-old 2>&1 | grep -c '^trial-entrypoint: ready$')"
echo "== 6 secrets in process lists, environment of mongod or logs"
docker exec $N-new sh -c 'cat /proc/[0-9]*/cmdline | tr "\0" " "; gosu mongodb cat /proc/1/environ | tr "\0" "\n"' | grep -cF -e "$SECRET" -e "$PW"; for c in old new re bad; do docker logs $N-$c 2>&1 | grep -cF -e "$SECRET" -e "$PW"; done | tr '\n' ' '; echo
