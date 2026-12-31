# MongoDB trial

A trial of MongoDB 8.0 as an ordinary app with a disk: one-member replica set,
data at `/data`, key file and root password from secret variables. The branch `mongo-trial-client` holds
a small app that connects through the private name and checks that acknowledged
writes survive a restart. It holds no data of anyone.

## Copies

`copy.sh` keeps copies of the whole database, users included, in a bucket:
one per weekday and one per month. Variables: `COPY_ENDPOINT`, `COPY_REGION`,
`COPY_BUCKET`, `COPY_KEY_ID`, `COPY_KEY_SECRET` (secret), and optionally `COPY_PREFIX`.

- Restore or move: start the app with a NEW disk and `COPY_LOAD=<object>`, for
  example `day-3`. It loads once, before `ready` appears in the log.
- `MONGO_ROOT_USER` and `MONGO_ROOT_PASSWORD` must be the ones of the old server:
  that user is not taken from the copy.
- `the copy of <day> FAILED` in the log needs a look. A load that did not finish is
  never followed by a copy.
- `test.sh` checks all of this with made-up data; it needs Docker and a MinIO image.
