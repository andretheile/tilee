// A stand-in for GitHub's API and for the hub's health address, for tools/deploy/test, as a process
// of its own (the tests run the deployer synchronously):
//   node fake-github.cjs <folder>
// It writes its port into <folder>/port, answers from <folder>/github.json, which a test changes
// between runs, and notes every request in <folder>/api-calls.jsonl:
//   GET /repos/<owner>/<name>/actions/workflows/<file>/runs   every run in github.json `runs`, not
//                                                             filtered: the deployer must filter
//   GET /repos/<owner>/<name>/actions/runs/<id>/jobs          github.json `jobs[<id>]`
//   GET /health                                               { ok, revision } of the image the stand-in
//                                                             docker's hub container runs
// With `limited: true` in github.json every API request is answered 403 with the rate headers.
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const dir = process.argv[2];
const read = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  } catch {
    return fallback;
  }
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  fs.appendFileSync(path.join(dir, 'api-calls.jsonl'), JSON.stringify({ path: url.pathname, query: url.search, agent: req.headers['user-agent'] ?? null, auth: req.headers.authorization ?? null }) + '\n');
  const send = (status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const github = read('github.json', {});
  if (url.pathname === '/health') {
    const docker = read('docker-state.json', {});
    const image = docker.images?.[docker.containers?.['board-hub']?.image] ?? {};
    return send(200, image.revision ? { ok: true, revision: image.revision } : { ok: true });
  }
  if (github.limited) return send(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9999999999' });
  let m = /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/[^/]+\/runs$/.exec(url.pathname);
  if (m) return send(200, { total_count: (github.runs ?? []).length, workflow_runs: github.runs ?? [] });
  m = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/jobs$/.exec(url.pathname);
  if (m) return send(200, { jobs: github.jobs?.[m[1]] ?? [] });
  send(404, { message: 'Not Found' });
});
// The port, written whole (a file renamed into place): the test reads it as soon as it is there.
server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(path.join(dir, 'port.new'), String(server.address().port));
  fs.renameSync(path.join(dir, 'port.new'), path.join(dir, 'port'));
});
