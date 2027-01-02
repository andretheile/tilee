// The authority that a server at home signs its own certificates with (scripts/own-authority, compose/own-authority.yaml):
// that it is good for this server alone, and stays. openssl checks it as a device does.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cleanupTmp, SCRIPTS, tmpDir } from './support/docker.ts';

afterEach(() => cleanupTmp());

/** A server's folder with the script in it. */
class Server {
  readonly #root = tmpDir('tilee-authority-');

  constructor() {
    fs.mkdirSync(path.join(this.#root, 'scripts'));
    fs.copyFileSync(path.join(SCRIPTS, 'own-authority'), path.join(this.#root, 'scripts/own-authority'));
  }

  makes(...args: string[]) {
    const { status, stdout, stderr } = spawnSync('/bin/bash', ['scripts/own-authority', ...args], { cwd: this.#root, encoding: 'utf8' });
    return { code: status, said: stdout + stderr };
  }

  read = (file: string) => fs.readFileSync(path.join(this.#root, 'own-authority', file), 'utf8');
  mode = (file: string) => (fs.statSync(path.join(this.#root, 'own-authority', file)).mode & 0o777).toString(8);

  /** Whether a device that trusts the authority takes a certificate for this name or address, signed as Caddy does it. */
  takes(name: string) {
    const openssl = (...args: string[]) => spawnSync('openssl', args, { cwd: path.join(this.#root, 'own-authority'), encoding: 'utf8' });
    const isAddress = /^[\d.]+$/.test(name);
    fs.writeFileSync(path.join(this.#root, 'own-authority/one.ext'), `subjectAltName=${isAddress ? 'IP' : 'DNS'}:${name}\n`);
    openssl('req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'one.key', '-subj', '/', '-config', '/dev/null', '-out', 'one.csr');
    openssl('x509', '-req', '-in', 'one.csr', '-CA', 'server.crt', '-CAkey', 'server.key', '-set_serial', '7', '-days', '30', '-extfile', 'one.ext', '-out', 'one.crt');
    return openssl('verify', '-CAfile', 'root.crt', '-untrusted', 'server.crt', '-purpose', 'sslserver', isAddress ? '-verify_ip' : '-verify_hostname', name, 'one.crt').status === 0;
  }
}

it('is good for the name it was made for and for nothing else, and its own key is nowhere', () => {
  const server = new Server();
  const { code, said } = server.makes('ann-pc.fritz.box');
  expect(code, said).toBe(0);
  expect(['ann-pc.fritz.box', 'bank.example', 'fritz.box', '192.168.1.20', '127.0.0.1'].filter((name) => server.takes(name))).toEqual(['ann-pc.fritz.box']);
  // The hub reads the certificate as another user; the key is the owner's.
  expect([server.mode('root.crt'), server.mode('server.key'), server.mode('.')]).toEqual(['644', '600', '755']);
  expect(server.read('root.crt') + server.read('server.crt')).not.toContain('PRIVATE KEY');
});

it('for an address it is good for those of private networks, and stays when the router gives another one', () => {
  const server = new Server();
  expect(server.makes('192.168.1.20').code).toBe(0);
  expect(['192.168.1.20', '10.0.0.7', '8.8.8.8', 'ann-pc.fritz.box'].filter((name) => server.takes(name))).toEqual(['192.168.1.20', '10.0.0.7']);
  const before = server.read('root.crt');
  expect(server.makes('192.168.1.99').said).toContain('is there already');
  expect(server.read('root.crt')).toBe(before);
});

it('stays for the same name, so that no device has to trust it again; another name or a wish makes a new one', () => {
  const server = new Server();
  server.makes('ann-pc.fritz.box');
  const first = server.read('root.crt');
  server.makes('ann-pc.fritz.box');
  expect(server.read('root.crt')).toBe(first);
  expect(server.makes('ann-pc.fritz.box', '--anew').code).toBe(0);
  const second = server.read('root.crt');
  expect(second).not.toBe(first);
  server.makes('tilee.home.arpa');
  expect([server.takes('tilee.home.arpa'), server.takes('ann-pc.fritz.box')]).toEqual([true, false]);
});

it.each(['', 'two names', 'a.example,DNS:bank.example', '../x', 'Ann.PC', '8.8.4.4', '172.32.0.1'])('takes no "%s" for a name or an address at home', (name) => {
  expect(new Server().makes(name).code).toBe(1);
});
