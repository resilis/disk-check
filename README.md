# MongoDB trial

A trial of MongoDB 8.0 as an ordinary app with a disk: one-member replica set,
data at `/data`, key file and root password from secret variables. The branch `mongo-trial-client` holds
a small app that connects through the private name and checks that acknowledged
writes survive a restart. It holds no data of anyone.
