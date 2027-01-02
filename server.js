// Trial client for a Valkey (Redis protocol), without any package.
// VK_URL is a secret variable: redis[s]://user:password@host:port. It is never returned or logged.
// It holds one connection open, asks twice a second, and notes each time the answers stop.
const http = require('http'), net = require('net'), tls = require('tls');
const u = new URL(process.env.VK_URL || 'redis://x:x@127.0.0.1:1'), secure = u.protocol === 'rediss:';
const password = decodeURIComponent(u.password), user = decodeURIComponent(u.username);
const s = { started: new Date().toISOString(), tls: secure, hostEnding: u.hostname.split('.').slice(1).join('.') || '(short name)', state: 'new', connects: 0, answers: 0, first: null, last: null, gaps: [], lastError: null, counter: null };
let socket, gapFrom = Date.now(), waiting = [], buffer = '';
const now = () => new Date().toISOString();
const clean = (m) => String(m).split(password || '\0').join('***').slice(0, 160);
function ask(...words) {
  return new Promise((ok, no) => {
    if (!socket || socket.destroyed) return no(new Error('no connection'));
    const t = setTimeout(() => { socket && socket.destroy(new Error('no answer for 3 s')); no(new Error('no answer')); }, 3000);
    waiting.push({ ok: (v) => { clearTimeout(t); ok(v); }, no: (e) => { clearTimeout(t); no(e); } });
    socket.write(`*${words.length}\r\n` + words.map((w) => `$${Buffer.byteLength(String(w))}\r\n${w}\r\n`).join(''));
  });
}
function read(data) {
  buffer += data.toString('latin1');
  for (;;) {
    const end = buffer.indexOf('\r\n'); if (end < 0) return;
    const kind = buffer[0], line = buffer.slice(1, end); let value = line, next = end + 2;
    if (kind === '$' && line !== '-1') { const n = Number(line); if (buffer.length < next + n + 2) return; value = buffer.slice(next, next + n); next += n + 2; } else if (kind === '$') value = null;
    buffer = buffer.slice(next); const w = waiting.shift(); if (w) kind === '-' ? w.no(new Error(value)) : w.ok(value);
  }
}
function lost(e) { s.state = 'lost'; if (e) s.lastError = now() + ' ' + clean(e.message); if (!gapFrom) gapFrom = Date.now(); waiting.splice(0).forEach((w) => w.no(e || new Error('closed'))); }
function connect() {
  buffer = ''; const to = { host: u.hostname, port: Number(u.port || 6379), servername: u.hostname };
  socket = secure ? tls.connect(to) : net.connect(to); socket.setNoDelay(true); socket.on('data', read);
  const mine = socket; socket.on('error', lost);
  socket.on('close', () => { if (mine === socket) { lost(); setTimeout(connect, 500); } });
  socket.on(secure ? 'secureConnect' : 'connect', async () => {
    try { await (user ? ask('AUTH', user, password) : ask('AUTH', password)); s.connects++; s.state = 'open'; s.keyAtConnect = await ask('GET', 'trial:counter'); console.log(now(), 'open, counter', s.keyAtConnect); } catch (e) { s.lastError = now() + ' ' + clean(e.message); mine.destroy(); }
  });
}
setInterval(async () => {
  if (s.state !== 'open') return;
  try { s.counter = await ask('INCR', 'trial:counter'); s.answers++; s.last = now(); s.first ||= s.last; if (gapFrom) { s.gaps.push({ until: s.last, seconds: (Date.now() - gapFrom) / 1000 }); s.gaps = s.gaps.slice(-20); gapFrom = 0; } } catch (e) { s.lastError = now() + ' ' + clean(e.message); if (!gapFrom) gapFrom = Date.now(); }
}, 500);
connect();
http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(s) + '\n'); }).listen(process.env.PORT || 8080);
process.on('SIGTERM', () => process.exit(0));
