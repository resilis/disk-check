#!/bin/bash
set -uo pipefail
N=mongocuttest; IMG=mongo-copy-test # docker build -t mongo-copy-test .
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
sums() { docker logs $N-$1 2>&1 | grep 'mongo-copy: sum' | tail -1; }; O=$(docker exec -e MONGO_ROOT_USER=root $N-old copy.sh sums)
for c in 0.7:10 1.5:0 2.2:10 3:0 4:0 5.5:10 7:0; do d=${c%:*}; k=${c#*:}
  docker rm -f $N-re >/dev/null 2>&1; docker volume rm $N-re >/dev/null 2>&1
  app re -e COPY_LOAD=move -e COPY_LOAD_WAIT=0; sleep $d; docker stop -t $k $N-re >/dev/null; L=$(docker logs $N-re 2>&1 | grep -E '^(trial-entry|mongo-copy)' | tail -1 | cut -c1-60)
  docker start $N-re >/dev/null; for i in $(seq 1 60); do [ "$(docker logs $N-re 2>&1 | grep -cE 'entrypoint: (NOT )?ready')" -gt 0 ] && break; sleep 0.5; done
  [ "$O" = "$(sums re)" ] && r=SAME || r=DIFFERENT
  echo "cut after $d s (grace $k), last line [$L]: $r, $(docker logs $N-re 2>&1 | grep -oE 'set aside in [^,]*|entrypoint: (NOT )?ready' | tail -2 | tr '\n' ' ')"
done
