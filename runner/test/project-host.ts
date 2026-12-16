// A stand-in for a git host and a package index, for tests: HTTPS
// with a certificate of its own CA, git's smart protocol through `git http-backend`, and a PEP 503
// index of wheels. No real outside service is asked. Used by the runner's tests on one machine and,
// copied into a container, by the container tests (project-host-cli.ts).

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

export interface StandInHost {
  host: string;
  port: number;
  /** The CA's certificate, which git and pip are told to trust. */
  ca: string;
  /** Every request's method and path, as it came. */
  seen: string[];
  /** The Authorization headers that came, decoded. */
  auth: string[];
  close(): Promise<void>;
}

export interface StandInOptions {
  /** Where the bare repositories are: <root>/<owner>/<name>.git */
  root: string;
  /** Wheels served at /simple/<project>/ and /files/<wheel>. */
  wheels?: string;
  host?: string;
  /** Paths (prefixes) that answer 401 unless this user:password comes. */
  private?: { prefix: string; credential: string };
  /** A path prefix that redirects (302) to another address. */
  redirect?: { prefix: string; to: string };
  /** A path prefix whose ref advertisement is an error with these words. */
  errorWords?: { prefix: string; words: string };
  listenHost?: string;
  /** A port to listen on (0: any). */
  port?: number;
  /** Certificates made before (in a container without openssl). */
  certs?: { ca: string; key: string; cert: string };
}

/** A CA and a server certificate for `host`, made with openssl. */
export function makeCertificates(dir: string, host: string): { ca: string; key: string; cert: string } {
  const run = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  // As strict a CA as Python 3.13's default context asks for (key usage, key identifiers).
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=Stand-in CA',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-addext', 'subjectKeyIdentifier=hash']);
  run(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', `/CN=${host}`]);
  fs.writeFileSync(path.join(dir, 'ext.cnf'), `subjectAltName=DNS:${host}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n`);
  run(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.pem', '-days', '2', '-extfile', 'ext.cnf']);
  return { ca: path.join(dir, 'ca.pem'), key: path.join(dir, 'server.key'), cert: path.join(dir, 'server.pem') };
}

export async function standInHost(opts: StandInOptions): Promise<StandInHost> {
  const host = opts.host ?? 'githost.test';
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-in-certs-'));
  const certs = opts.certs ?? makeCertificates(certDir, host);
  const seen: string[] = [];
  const auth: string[] = [];
  const server = https.createServer({ key: fs.readFileSync(certs.key), cert: fs.readFileSync(certs.cert) }, (req, res) => {
    const url = new URL(req.url ?? '/', `https://${host}`);
    seen.push(`${req.method} ${url.pathname}${url.search}`);
    if (req.headers.authorization?.startsWith('Basic ')) auth.push(Buffer.from(req.headers.authorization.slice(6), 'base64').toString('utf8'));
    if (opts.redirect && url.pathname.startsWith(opts.redirect.prefix)) {
      res.writeHead(302, { location: `${opts.redirect.to}${url.pathname}${url.search}` });
      return void res.end();
    }
    if (opts.private && url.pathname.startsWith(opts.private.prefix)) {
      const given = req.headers.authorization?.startsWith('Basic ') ? Buffer.from(req.headers.authorization.slice(6), 'base64').toString('utf8') : '';
      if (given !== opts.private.credential) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="stand-in"' });
        return void res.end();
      }
    }
    if (opts.errorWords && url.pathname.startsWith(opts.errorWords.prefix)) {
      const pkt = (s: string) => (s.length + 4).toString(16).padStart(4, '0') + s;
      res.writeHead(200, { 'content-type': 'application/x-git-upload-pack-advertisement', 'cache-control': 'no-cache' });
      return void res.end(`${pkt('# service=git-upload-pack\n')}0000${pkt(`ERR ${opts.errorWords.words}`)}`);
    }
    if (opts.wheels && url.pathname.startsWith('/simple/')) {
      const project = url.pathname.split('/')[2] ?? '';
      const files = fs.readdirSync(opts.wheels).filter((f) => f.toLowerCase().replace(/_/g, '-').startsWith(`${project.toLowerCase()}-`));
      if (!files.length) {
        res.writeHead(404);
        return void res.end();
      }
      const links = files.map((f) => {
        const sha = createHash('sha256').update(fs.readFileSync(path.join(opts.wheels!, f))).digest('hex');
        return `<a href="/files/${f}#sha256=${sha}">${f}</a>`;
      });
      res.writeHead(200, { 'content-type': 'text/html' });
      return void res.end(`<!DOCTYPE html><html><body>${links.join('\n')}</body></html>`);
    }
    // PyPI's record of a release: its files and their sha256 (what bin/board project lock reads).
    const release = opts.wheels ? /^\/pypi\/([^/]+)\/([^/]+)\/json$/.exec(url.pathname) : null;
    if (release) {
      const key = release[1]!.toLowerCase().replace(/[-_.]+/g, '-');
      const files = fs.readdirSync(opts.wheels!).filter((f) => {
        const [dist, version] = f.replace(/\.tar\.gz$/, '').split('-');
        return dist!.toLowerCase().replace(/[-_.]+/g, '-') === key && version === release[2];
      });
      if (!files.length) {
        res.writeHead(404);
        return void res.end();
      }
      const urls = files.map((f) => ({
        filename: f,
        packagetype: f.endsWith('.whl') ? 'bdist_wheel' : 'sdist',
        digests: { sha256: createHash('sha256').update(fs.readFileSync(path.join(opts.wheels!, f))).digest('hex') },
      }));
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ info: { name: release[1], version: release[2] }, urls }));
    }
    if (opts.wheels && url.pathname.startsWith('/files/')) {
      const file = path.join(opts.wheels, path.basename(url.pathname));
      if (!fs.existsSync(file)) {
        res.writeHead(404);
        return void res.end();
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return void res.end(fs.readFileSync(file));
    }
    // git's smart protocol, by git http-backend as a CGI program.
    const backend = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: opts.root,
        GIT_HTTP_EXPORT_ALL: '1',
        // The repositories may belong to another user than this server's (a test's volume).
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'safe.directory',
        GIT_CONFIG_VALUE_0: '*',
        PATH_INFO: decodeURIComponent(url.pathname),
        REQUEST_METHOD: req.method ?? 'GET',
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        REMOTE_ADDR: '127.0.0.1',
        ...(req.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: String(req.headers['content-encoding']) } : {}),
        ...(req.headers['git-protocol'] ? { GIT_PROTOCOL: String(req.headers['git-protocol']) } : {}),
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    req.pipe(backend.stdin);
    let head = Buffer.alloc(0);
    let headDone = false;
    backend.stdout.on('data', (chunk: Buffer) => {
      if (headDone) return void res.write(chunk);
      head = Buffer.concat([head, chunk]);
      const at = head.indexOf('\r\n\r\n');
      const at2 = head.indexOf('\n\n');
      const end = at >= 0 ? at + 4 : at2 >= 0 ? at2 + 2 : -1;
      if (end < 0) return;
      headDone = true;
      const lines = head.subarray(0, end).toString('utf8').split(/\r?\n/).filter(Boolean);
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of lines) {
        const i = line.indexOf(':');
        const key = line.slice(0, i).trim().toLowerCase();
        const value = line.slice(i + 1).trim();
        if (key === 'status') status = Number(value.split(' ')[0]) || 200;
        else headers[key] = value;
      }
      res.writeHead(status, headers);
      res.write(head.subarray(end));
    });
    backend.on('close', () => res.end());
  });
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, opts.listenHost ?? '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    host,
    port,
    ca: certs.ca,
    seen,
    auth,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          fs.rmSync(certDir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}

/** A bare repository at <root>/<owner>/<name>.git that serves any commit it holds by its id. */
export function bareRepo(root: string, owner: string, name: string): string {
  const dir = path.join(root, owner, `${name}.git`);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', dir]);
  execFileSync('git', ['-C', dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true']);
  execFileSync('git', ['-C', dir, 'config', 'uploadpack.allowReachableSHA1InWant', 'true']);
  execFileSync('git', ['-C', dir, 'config', 'http.receivepack', 'false']);
  return dir;
}

/**
 * A wheel of a pure-Python package `name` at `version` with one module, made by hand (no build tool);
 * with `scripts`, the console scripts its metadata names (command: module:function), and with
 * `requires`, the packages it depends on.
 */
export function makeWheel(dir: string, name: string, version: string, module: string, source: string, scripts: Record<string, string> = {}, requires: string[] = [], extra: Record<string, string> = {}): string {
  const dist = `${name.replace(/-/g, '_')}-${version}`;
  const file = path.join(dir, `${dist}-py3-none-any.whl`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wheel-'));
  const files: Record<string, string> = {
    [`${module}.py`]: source,
    [`${dist}.dist-info/METADATA`]: `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\n${requires.map((r) => `Requires-Dist: ${r}\n`).join('')}`,
    [`${dist}.dist-info/WHEEL`]: 'Wheel-Version: 1.0\nGenerator: stand-in\nRoot-Is-Purelib: true\nTag: py3-none-any\n',
    ...(Object.keys(scripts).length ? { [`${dist}.dist-info/entry_points.txt`]: `[console_scripts]\n${Object.entries(scripts).map(([k, v]) => `${k} = ${v}`).join('\n')}\n` } : {}),
    // More files of the wheel, such as a package's contract (`<folder>/contract.toml`).
    ...extra,
  };
  const record: string[] = [];
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, rel), text);
    const digest = createHash('sha256').update(text).digest('base64url');
    record.push(`${rel},sha256=${digest},${Buffer.byteLength(text)}`);
  }
  record.push(`${dist}.dist-info/RECORD,,`);
  fs.writeFileSync(path.join(tmp, `${dist}.dist-info/RECORD`), `${record.join('\n')}\n`);
  execFileSync('python3', ['-I', '-c', 'import os, sys, zipfile\nz = zipfile.ZipFile(sys.argv[1], "w")\nfor root, _, names in os.walk(sys.argv[2]):\n    for n in names:\n        p = os.path.join(root, n)\n        z.write(p, os.path.relpath(p, sys.argv[2]))\nz.close()', file, tmp]);
  fs.rmSync(tmp, { recursive: true, force: true });
  return file;
}
