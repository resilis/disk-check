// Trial app: shows how this app's outbound connections look from outside.
// Every route but / needs the header x-check-token with the value of CHECK_TOKEN.
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const TOKEN = process.env.CHECK_TOKEN || '';
const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });

// The address an outside service sees. The connection is kept open, so a
// later call shows whether an idle connection still works.
function seenAddress(host, path) {
  return new Promise((resolve) => {
    const started = Date.now();
    const request = https.get({ host, path, agent, family: 4, timeout: 10000 }, (response) => {
      let body = '';
      response.on('data', (chunk) => { if (body.length < 200) body += chunk; });
      response.on('end', () => resolve({
        host, status: response.statusCode, seen: body.trim().slice(0, 64),
        reusedConnection: request.reusedSocket, ms: Date.now() - started,
      }));
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', (error) => resolve({ host, error: error.code || error.message, ms: Date.now() - started }));
  });
}

// Opens a TCP connection and closes it. Nothing is sent.
function open(host, port) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host, port, family: 4 });
    const done = (result) => { socket.destroy(); resolve({ host, port, result, ms: Date.now() - started }); };
    socket.setTimeout(8000, () => done('timeout'));
    socket.once('connect', () => {
      // A relay may accept first and close when its far side refuses.
      const wait = setTimeout(() => done('connected'), 1500);
      socket.once('close', () => { clearTimeout(wait); done('closed after connect'); });
      socket.once('error', (error) => { clearTimeout(wait); done(error.code || 'error'); });
    });
    socket.once('error', (error) => done(error.code || 'error'));
  });
}

// Calls another app of ours by its public name and reports what came back.
const OWN = /(\.resilis\.app|\.cx\.resilis\.net)$/;
function fetchOwn(target) {
  return new Promise((resolve) => {
    const started = Date.now();
    const lib = target.protocol === 'https:' ? https : http;
    const request = lib.get(target, { family: 4, timeout: 10000, agent: false }, (response) => {
      let body = '';
      response.on('data', (chunk) => { if (body.length < 600) body += chunk; });
      response.on('end', () => resolve({
        url: target.href, status: response.statusCode, location: response.headers.location,
        peer: response.socket.remoteAddress, body: body.slice(0, 600), ms: Date.now() - started,
      }));
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', (error) => resolve({ url: target.href, error: error.code || error.message, ms: Date.now() - started }));
  });
}

// What this app is told about its caller.
const SHOWN = ['host', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'x-envoy-internal', 'x-envoy-external-address', 'x-request-id', 'via'];

http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://app');
  const send = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body) + '\n');
  };
  if (url.pathname === '/') return send(200, { app: 'outbound-trial' });
  if (url.pathname === '/headers') {
    const seen = {};
    for (const name of SHOWN) if (request.headers[name] !== undefined) seen[name] = request.headers[name];
    return send(200, { app: 'outbound-trial', headers: seen, others: Object.keys(request.headers).filter((n) => !SHOWN.includes(n)).sort() });
  }
  if (!TOKEN || request.headers['x-check-token'] !== TOKEN) return send(403, { error: 'token' });
  if (url.pathname === '/ip') {
    return send(200, { at: new Date().toISOString(), answers: [await seenAddress('checkip.amazonaws.com', '/'), await seenAddress('api.ipify.org', '/')] });
  }
  if (url.pathname === '/fresh') {
    // A new connection with a full answer, or the error, within 3 seconds.
    return send(200, await new Promise((resolve) => {
      const started = Date.now();
      const call = https.get({ host: 'checkip.amazonaws.com', path: '/', family: 4, agent: false, headers: { connection: 'close' } }, (answer) => {
        let body = '';
        answer.on('data', (chunk) => { body += chunk; });
        answer.on('end', () => resolve({ started, seen: body.trim().slice(0, 64), ms: Date.now() - started }));
      });
      const limit = setTimeout(() => call.destroy(new Error('timeout')), 3000);
      call.on('close', () => clearTimeout(limit));
      call.on('error', (error) => resolve({ started, error: error.code || error.message, ms: Date.now() - started }));
    }));
  }
  if (url.pathname === '/tcp') {
    const port = Number(url.searchParams.get('port'));
    const host = url.searchParams.get('host') || '';
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return send(400, { error: 'host and port' });
    return send(200, await open(host, port));
  }
  if (url.pathname === '/fetch') {
    let target;
    try { target = new URL(url.searchParams.get('url')); } catch { return send(400, { error: 'url' }); }
    if (!['http:', 'https:'].includes(target.protocol) || !OWN.test(target.hostname)) return send(400, { error: 'only our own app names' });
    return send(200, await fetchOwn(target));
  }
  return send(404, { error: 'not found' });
}).listen(Number(process.env.PORT || 8080), '0.0.0.0');
