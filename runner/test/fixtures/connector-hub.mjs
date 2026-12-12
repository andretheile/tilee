// A stand-in of the hub's connector routes, for connector-container.test.ts: the routes a connector
// calls (runner/src/connector.ts), with the connector token TOKEN, and test routes to set the tiles
// and send a trigger. Not the hub: no person, no yes, no checks beyond the token.
//
//   node connector-hub.mjs <port>     TOKEN in the environment
//
//   POST /mock/tiles     { tiles: [{ widget, digest, reaches }], files: { <widget>: [{ path, exec, content }] } }
//   POST /mock/trigger   { id, type, ... }        sent on the trigger stream
//   GET  /mock/state                              what the connector sent: data, results, secrets, statuses

import http from 'node:http';

const port = Number(process.argv[2] ?? 4400);
const token = process.env.TOKEN ?? '';
const streams = new Set();
const state = { tiles: [], files: {}, data: {}, results: [], secrets: [], statuses: [], fileAsks: [], connects: 0 };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://hub');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  let body;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  const json = (status, value) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  const p = url.pathname;
  console.log(`${new Date().toISOString()} ${req.method} ${p}`);
  if (p === '/mock/tiles' && req.method === 'POST') {
    state.tiles = body.tiles;
    state.files = body.files;
    return json(200, { ok: true });
  }
  if (p === '/mock/trigger' && req.method === 'POST') {
    for (const s of streams) s.write(`event: trigger\ndata: ${JSON.stringify(body)}\n\n`);
    return json(200, { sent: streams.size });
  }
  if (p === '/mock/state' && req.method === 'GET') return json(200, { ...state, online: streams.size });
  if (req.headers.authorization !== `Bearer ${token}`) return json(401, { error: { code: 'unauthorized', message: 'not the connector token' } });
  if (p === '/api/connector/triggers') {
    state.connects += 1;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write(': hello\n\n');
    streams.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    res.on('close', () => {
      clearInterval(ping);
      streams.delete(res);
    });
    return;
  }
  if (p === '/api/connector/tiles' && req.method === 'GET') return json(200, { tiles: state.tiles });
  const files = /^\/api\/connector\/tiles\/([^/]+)\/files$/.exec(p);
  if (files && req.method === 'GET') {
    const widget = decodeURIComponent(files[1]);
    const tile = state.tiles.find((t) => t.widget === widget);
    state.fileAsks.push(`${widget}@${url.searchParams.get('digest')}`);
    if (!tile || url.searchParams.get('digest') !== tile.digest) return json(404, { error: { code: 'unknown_widget', message: 'no such tile at that digest' } });
    return json(200, { widget, digest: tile.digest, files: state.files[widget] ?? [] });
  }
  if (p === '/api/connector/refresh-status') {
    if (req.method === 'PUT') {
      state.statuses.push(body?.widgets ?? {});
      if (state.statuses.length > 200) state.statuses.shift();
      return json(200, { ok: true });
    }
    return json(200, { widgets: {} });
  }
  if (p === '/api/connector/secrets' && req.method === 'PUT') {
    state.secrets.push(body);
    return json(200, { ok: true });
  }
  const result = /^\/api\/connector\/triggers\/([^/]+)\/result$/.exec(p);
  if (result && req.method === 'POST') {
    state.results.push({ id: decodeURIComponent(result[1]), ...body });
    return json(200, { ok: true });
  }
  const data = /^\/api\/data\/([^/]+)$/.exec(p);
  if (data) {
    const widget = decodeURIComponent(data[1]);
    if (req.method === 'PUT') {
      state.data[widget] = body;
      return json(200, { updatedAt: new Date().toISOString() });
    }
    return json(200, { data: state.data[widget] ?? null, updatedAt: null });
  }
  return json(404, { error: { code: 'not_found', message: `${req.method} ${p}` } });
});

server.listen(port, '0.0.0.0', () => console.log(`${new Date().toISOString()} connector hub listening on ${port}`));
const stop = () => {
  for (const s of streams) s.destroy();
  server.close(() => process.exit(0));
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
