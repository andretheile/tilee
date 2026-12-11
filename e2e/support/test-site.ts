// A small https site on this machine, for embed tiles: it answers at
// https://localhost:<port>/ and https://127.0.0.1:<port>/ with a self-signed certificate made for
// the run with openssl, and records every request with the host it was made for. `/redirect`
// sends the frame to the other host name, which no account allows.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

export interface TestSite {
  port: number;
  /** `localhost:<port>`: the host an account allows. */
  host: string;
  url: string;
  /** `host path` of every request, in order. */
  requests: string[];
  close(): Promise<void>;
}

export async function startTestSite(): Promise<TestSite> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-site-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`openssl could not make a certificate: ${made.stderr}`);
  const requests: string[] = [];
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    const host = req.headers.host ?? '';
    requests.push(`${host} ${req.url}`);
    if (req.url?.startsWith('/redirect')) {
      const port = host.split(':')[1] ?? '';
      res.writeHead(302, { location: `https://127.0.0.1:${port}/evil` }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Test site</title></head>
<body style="font:16px system-ui;margin:16px"><h1 id="site">The embedded test site</h1><p id="path">${(req.url ?? '').replace(/[<>&"]/g, '')}</p><p id="referrer"></p>
<script>document.getElementById('referrer').textContent = 'referrer:' + document.referrer;</script></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    host: `localhost:${port}`,
    url: `https://localhost:${port}/`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          fs.rmSync(dir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}
