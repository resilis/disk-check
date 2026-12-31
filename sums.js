// One line per database: MongoDB's own checksum over all collections, and the
// number of documents. Two servers with the same lines hold the same documents.
db.getSiblingDB("admin").auth(process.env.MONGO_ROOT_USER, process.env.MONGO_ROOT_PASSWORD);
for (const {name} of db.adminCommand({listDatabases: 1, nameOnly: true}).databases.sort((a, b) => a.name < b.name ? -1 : 1)) {
  if (["admin", "config", "local"].includes(name)) continue;
  const one = db.getSiblingDB(name), infos = one.getCollectionInfos({type: {$in: ["collection", "timeseries"]}}).filter(c => !c.name.startsWith("system."));
  const documents = infos.reduce((n, c) => n + one.getCollection(c.name).countDocuments({}), 0);
  const indexes = infos.reduce((n, c) => n + (c.type === "collection" ? one.getCollection(c.name).getIndexes().length : 0), 0);
  print(`mongo-copy: sum ${name} ${one.runCommand({dbHash: 1}).md5} collections=${infos.length} documents=${documents} indexes=${indexes} users=${one.getUsers().users.length}`);
}
