// The stand-in hub as a program, for the container test (container.test.ts): in one container it
// serves the provisioner's paths on the Unix socket in the volume board-provision (stand-in-hub.ts), the
// runner's paths on TCP 4400 for the workspaces it makes (runner/test/mock-hub.ts, which hands out the
// workspace tokens the create jobs carry), and, on TCP 4499, a control path for the test:
//
//   POST /control/provisioner-token          -> { token }  a new provisioner token; the earlier one stops working
//   POST /control/jobs { type, handle }      -> { id }     queues a job
//   POST /control/requeue/<id>                             the hub's own try again
//   GET  /control/jobs/<id>                  -> { state, events, tokens }
//   GET  /control/tokens                     -> every workspace token it ever wrote
//   GET  /control/online/<handle>            -> { online } whether that workspace's runner is connected
//   GET  /control/inventories                -> what the provisioner sent
//
//   node /work/e2e/scripts/support/stand-in-hub-cli.ts      (SOCKET, default /run/board-provision/hub.sock)

import http from 'node:http';
import { MockHub } from '../../../runner/test/mock-hub.ts';
import { newProvisionerToken, StandInHub } from './stand-in-hub.ts';

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
const mock = new MockHub({ host: '0.0.0.0', port: 4400, log: () => {} });
await mock.listen();
const written: string[] = [];
const hub = new StandInHub({
  socketPath: process.env.SOCKET ?? '/run/board-provision/hub.sock',
  token: newProvisionerToken(),
  makeToken: (handle) => {
    const token = mock.issueToken(handle);
    written.push(token);
    return token;
  },
});
await hub.listen();
log('stand-in hub listening');

const reply = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const control = http
  .createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const url = req.url ?? '';
    let m: RegExpExecArray | null;
    if (req.method === 'POST' && url === '/control/provisioner-token') {
      hub.token = newProvisionerToken();
      return reply(res, 200, { token: hub.token });
    }
    if (req.method === 'POST' && url === '/control/jobs') {
      const { type, handle } = JSON.parse(text) as { type: string; handle: string };
      return reply(res, 200, { id: hub.queue(type, handle) });
    }
    if (req.method === 'POST' && (m = /^\/control\/requeue\/([^/]+)$/.exec(url))) {
      hub.requeue(m[1]!);
      return reply(res, 200, { ok: true });
    }
    if (req.method === 'GET' && (m = /^\/control\/jobs\/([^/]+)$/.exec(url))) {
      const job = hub.jobs.get(m[1]!);
      return job ? reply(res, 200, { state: job.state, events: job.events, tokens: job.tokens.length }) : reply(res, 404, {});
    }
    if (req.method === 'GET' && url === '/control/tokens') return reply(res, 200, { tokens: written });
    if (req.method === 'GET' && (m = /^\/control\/online\/([^/]+)$/.exec(url))) return reply(res, 200, { online: mock.online(m[1]!) });
    if (req.method === 'GET' && url === '/control/inventories') return reply(res, 200, { inventories: hub.inventories });
    return reply(res, 404, {});
  })
  .listen(4499, '0.0.0.0');
// The test's client keeps a connection 4 seconds; the server keeps it longer, so that it is never the
// one that closes it at the moment the client sends on it again ("other side closed", seen after a
// test that left the control port alone for 17 seconds). A job's POST is never sent twice.
control.keepAliveTimeout = 60_000;

process.on('SIGTERM', () => process.exit(0));
