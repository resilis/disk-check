// Trial client: connects to a PostgreSQL database by the host name it is given.
// PG_URL is a secret variable (a normal connection string). PG_HOST, when set,
// replaces only the host of that string; PG_SSL is "off" or "require".
// The string and its password are never returned or logged.
const http = require('http');
const { Client } = require('pg');

function settings(query) {
  const u = new URL(process.env.PG_URL);
  const host = query.get('host') || process.env.PG_HOST || u.hostname;
  const ssl = (query.get('ssl') || process.env.PG_SSL || 'off') === 'require';
  return {
    host, port: Number(u.port || 5432), user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password), database: u.pathname.slice(1),
    ssl: ssl ? { rejectUnauthorized: query.get('verify') === '1' } : false,
    // The string of a shared database may carry "options" (its project). An
    // old internal name is used without it: options=0 leaves it out.
    options: (query.get('options') || process.env.PG_OPTIONS) === '0' ? undefined : (u.searchParams.get('options') || undefined),
    connectionTimeoutMillis: 10000, wantSsl: ssl,
  };
}

function clean(message) {
  let m = String(message);
  try { const u = new URL(process.env.PG_URL); if (u.password) m = m.split(decodeURIComponent(u.password)).join('***').split(u.password).join('***'); } catch (_) {}
  return m.slice(0, 240);
}

async function connect(query) {
  const s = settings(query);
  const client = new Client(s);
  const t0 = Date.now();
  try {
    await client.connect();
    const connectMs = Date.now() - t0;
    const r = await client.query(`select current_setting('server_version') as version,
      (select ssl from pg_stat_ssl where pid = pg_backend_pid()) as ssl,
      (select count(*) from pg_catalog.pg_tables where schemaname = 'public') as public_tables`);
    return { ok: true, host: s.host, port: s.port, askedSsl: s.wantSsl, sentOptions: Boolean(s.options), connectMs, ms: Date.now() - t0, ...r.rows[0] };
  } finally { await client.end().catch(() => {}); }
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body) + '\n'); };
  if (url.pathname === '/') return send(200, { app: 'pg-trial-client', hostDefault: process.env.PG_HOST || '(from the string)' });
  if (url.pathname === '/connect') {
    try {
      // "prefer" is what libpq does by default: ask for TLS, go on without it
      // when the server says no.
      if ((url.searchParams.get('ssl') || process.env.PG_SSL) === 'prefer') {
        const first = new URLSearchParams(url.searchParams); first.set('ssl', 'require');
        try { return send(200, { mode: 'prefer', ...(await connect(first)) }); }
        catch (e) {
          if (!/does not support SSL/i.test(String(e.message))) throw e;
          const second = new URLSearchParams(url.searchParams); second.set('ssl', 'off');
          return send(200, { mode: 'prefer', tlsRefusedByServer: true, ...(await connect(second)) });
        }
      }
      return send(200, await connect(url.searchParams));
    }
    catch (e) { return send(502, { ok: false, host: url.searchParams.get('host') || process.env.PG_HOST || '(from the string)', error: clean(e.message), code: e.code || '' }); }
  }
  // Test rows for a database move: /fill?rows=N adds rows, /sum reads them all.
  if (url.pathname === '/fill' || url.pathname === '/sum') {
    const client = new Client(settings(url.searchParams));
    try {
      await client.connect();
      if (url.pathname === '/fill') {
        await client.query('create table if not exists move_check (id bigserial primary key, at timestamptz not null default clock_timestamp(), body text not null, unique (id, body))');
        await client.query("insert into move_check (body) select md5(random()::text) || ' äöü ' || repeat('x', (random() * 400)::int) from generate_series(1, $1::int)", [Math.min(Number(url.searchParams.get('rows')) || 1, 200000)]);
      }
      const r = await client.query("select count(*)::int as rows, max(id)::int as last_id, md5(string_agg(md5(id || at::text || body), '' order by id)) as sum, pg_database_size(current_database())::bigint as bytes, (select last_value from move_check_id_seq)::int as next from move_check");
      return send(200, r.rows[0]);
    } catch (e) { return send(502, { error: clean(e.message), code: e.code || '' }); }
    finally { await client.end().catch(() => {}); }
  }
  send(404, { error: 'not found' });
}).listen(Number(process.env.PORT || 8080), () => console.log('pg-trial-client listening'));
