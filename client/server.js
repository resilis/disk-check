// Trial client: connects to the MongoDB trial app through its private name.
// The password comes from a secret variable and is never returned or logged.
const http = require('http');
const { MongoClient } = require('mongodb');

const host = process.env.MONGO_HOST;           // the name the apps use, without port
const password = process.env.MONGO_ROOT_PASSWORD;
const url = (mode) => `mongodb://root:${encodeURIComponent(password)}@${host}:27017/trial?authSource=admin` +
  (mode === 'rs' ? '&replicaSet=rs0' : '&directConnection=true');

const state = { running: false, sent: 0, acked: 0, lastAcked: 0, errors: 0, lastError: '', lastErrorAt: '', started: '' };
let writer;

async function withClient(mode, fn) {
  const client = new MongoClient(url(mode), { serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000 });
  const t0 = Date.now();
  try { await client.connect(); return { ms: Date.now() - t0, ...(await fn(client)) }; }
  finally { await client.close().catch(() => {}); }
}

async function connectCheck(mode) {
  return withClient(mode, async (client) => {
    const hello = await client.db('admin').command({ hello: 1 });
    return { mode, setName: hello.setName, primary: hello.primary, hosts: hello.hosts, writable: hello.isWritablePrimary };
  });
}

async function writeLoop(mode, defaults, pauseMs) {
  Object.assign(state, { sent: 0, acked: 0, lastAcked: 0, errors: 0, lastError: '', lastErrorAt: '' });
  state.running = true; state.started = new Date().toISOString();
  // defaults: no write concern from us, so the driver's and the set's defaults decide.
  state.writeConcern = defaults ? 'driver defaults' : 'majority, journal';
  const options = defaults ? {} : { writeConcern: { w: 'majority', j: true } };
  writer = new MongoClient(url(mode), { serverSelectionTimeoutMS: 5000 });
  const col = writer.db('trial').collection('writes');
  while (state.running) {
    const seq = ++state.sent;
    try {
      await col.insertOne({ _id: `${state.started}-${seq}`, run: state.started, seq, at: new Date() }, options);
      state.acked++; state.lastAcked = seq;
    } catch (e) {
      state.errors++; state.lastError = String(e.message).slice(0, 200); state.lastErrorAt = new Date().toISOString();
      await new Promise((r) => setTimeout(r, 500));
    }
    if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
  }
  await writer.close().catch(() => {});
}

// Every acknowledged write of this run must be in the database.
async function verify(mode) {
  return withClient(mode, async (client) => {
    const col = client.db('trial').collection('writes');
    const found = await col.countDocuments({ run: state.started });
    const top = await col.find({ run: state.started }).sort({ seq: -1 }).limit(1).toArray();
    return { run: state.started, acked: state.acked, found, highestStored: top[0] ? top[0].seq : 0, lastAcked: state.lastAcked,
      ackedButMissing: Math.max(0, state.acked - found) };
  });
}

// Fill: ordinary documents of about 1 KB, half of each made of random bytes,
// until the collection holds the asked size. For a copy and load at real size.
const fill = { running: false, targetMb: 0, docs: 0, mb: 0, errors: 0, lastError: '', started: '', ended: '' };
async function fillLoop(mode, targetMb) {
  const crypto = require('crypto');
  Object.assign(fill, { running: true, targetMb, docs: 0, mb: 0, errors: 0, lastError: '', started: new Date().toISOString(), ended: '' });
  const client = new MongoClient(url(mode), { serverSelectionTimeoutMS: 8000 });
  try {
    const col = client.db('trial').collection('fill');
    while (fill.running && fill.mb < targetMb) {
      const batch = [];
      for (let i = 0; i < 1000; i++) batch.push({ school: 'school-' + (i % 50), term: 2026, at: new Date(), note: 'x'.repeat(380), blob: crypto.randomBytes(285).toString('base64') });
      try { await col.insertMany(batch, { ordered: false }); fill.docs += batch.length; fill.mb = Math.round(fill.docs * 0.00095 * 10) / 10; }
      catch (e) { fill.errors++; fill.lastError = String(e.message).slice(0, 200); await new Promise((r) => setTimeout(r, 1000)); }
    }
  } finally { fill.running = false; fill.ended = new Date().toISOString(); await client.close().catch(() => {}); }
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const mode = u.searchParams.get('mode') === 'direct' ? 'direct' : 'rs';
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body) + '\n'); };
  try {
    if (u.pathname === '/') return send(200, { ok: true, host, hasPassword: Boolean(password) });
    if (u.pathname === '/connect') return send(200, await connectCheck(mode));
    if (u.pathname === '/write/start') { const defaults = u.searchParams.get('wc') === 'default'; const pause = u.searchParams.has('pause') ? Number(u.searchParams.get('pause')) : 20;
      if (!state.running) writeLoop(mode, defaults, pause); return send(200, { started: true, mode, defaults, pause }); }
    if (u.pathname === '/write/stop') { state.running = false; return send(200, state); }
    if (u.pathname === '/write/status') return send(200, state);
    if (u.pathname === '/write/verify') return send(200, await verify(mode));
    if (u.pathname === '/fill/start') { const mb = Math.min(4000, Number(u.searchParams.get('mb') || 100)); if (!fill.running) fillLoop(mode, mb).catch((e) => { fill.lastError = String(e.message).slice(0, 200); }); return send(200, { started: true, mb }); }
    if (u.pathname === '/fill/stop') { fill.running = false; return send(200, fill); }
    if (u.pathname === '/fill/status') return send(200, fill);
    if (u.pathname === '/size') return send(200, await withClient(mode, async (client) => {
      const st = await client.db('trial').command({ dbStats: 1 });
      return { fillDocs: await client.db('trial').collection('fill').estimatedDocumentCount(), dataMb: Math.round(st.dataSize / 1048576), storageMb: Math.round(st.storageSize / 1048576), indexMb: Math.round(st.indexSize / 1048576) };
    }));
    if (u.pathname === '/count') return send(200, await withClient(mode, async (client) => {
      const col = client.db('trial').collection('writes');
      const runs = await col.aggregate([{ $group: { _id: '$run', n: { $sum: 1 }, top: { $max: '$seq' } } }, { $sort: { _id: 1 } }]).toArray();
      return { total: await col.countDocuments({}), runs: runs.map((r) => ({ run: r._id, n: r.n, top: r.top })) };
    }));
    send(404, { error: 'not found' });
  } catch (e) { send(500, { error: String(e.message).slice(0, 300) }); }
}).listen(Number(process.env.PORT || 8080), '0.0.0.0');
