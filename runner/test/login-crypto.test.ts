// The encryption of the pasted code and the pseudo-terminal.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CodeError, LoginKey, MAX_CIPHERTEXT_BYTES, checkCode } from '../src/login-crypto.ts';
import { Pty, findUrls, screenText } from '../src/pty.ts';
import { pageEncrypt, type Jwk } from './agents-helpers.ts';
import { RUNNER_DIR, until } from './helpers.ts';

const VECTOR = JSON.parse(fs.readFileSync(path.join(RUNNER_DIR, '..', 'docs', 'test-vectors', 'login-code.json'), 'utf8'));

describe('login code encryption', () => {
  it('decrypts the test vector, which was made with Web Crypto', () => {
    expect(VECTOR.testOnly).toBe(true);
    expect(VECTOR.description).toMatch(/^TEST VALUES ONLY/);
    const key = LoginKey.fromPrivateJwk(VECTOR.runnerKey.privateJwk);
    expect(key.publicJwk).toEqual(VECTOR.runnerKey.publicJwk);
    expect(key.decrypt(VECTOR.login, VECTOR.request)).toBe(VECTOR.code);
  });

  it('the page side (Web Crypto) reproduces the vector byte for byte', async () => {
    const encrypted = await pageEncrypt(VECTOR.runnerKey.publicJwk, VECTOR.login, VECTOR.code, {
      pagePrivateJwk: VECTOR.pageKey.privateJwk as Jwk,
      pagePublicJwk: VECTOR.pageKey.publicJwk as Jwk,
      iv: new Uint8Array(Buffer.from(VECTOR.iv, 'base64url')),
    });
    expect(encrypted).toEqual(VECTOR.request);
  });

  it('round trip with a fresh key; the public key is a bare P-256 JWK', async () => {
    const key = LoginKey.generate();
    expect(Object.keys(key.publicJwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    const sealed = await pageEncrypt(key.publicJwk, 'lg_1', 'abc#def');
    expect(key.decrypt('lg_1', sealed)).toBe('abc#def');
    key.destroy();
    expect(() => key.decrypt('lg_1', sealed)).toThrow(CodeError);
  });

  it('refuses a wrong login id, a wrong key, flipped bits in any part, and malformed input', async () => {
    const key = LoginKey.fromPrivateJwk(VECTOR.runnerKey.privateJwk);
    const req = VECTOR.request;
    const flip = (b64: string, i: number) => {
      const bytes = Buffer.from(b64, 'base64url');
      bytes[i] = bytes[i]! ^ 0x80;
      return bytes.toString('base64url');
    };
    const refuses = (login: string, r: Record<string, unknown>) => expect(() => key.decrypt(login, r as never)).toThrow(CodeError);
    refuses('lg_other', req);
    refuses(VECTOR.login, { ...req, ciphertext: flip(req.ciphertext, 0) });
    refuses(VECTOR.login, { ...req, ciphertext: flip(req.ciphertext, Buffer.from(req.ciphertext, 'base64url').length - 1) }); // the tag
    refuses(VECTOR.login, { ...req, iv: flip(req.iv, 3) });
    refuses(VECTOR.login, { ...req, ephemeralKey: VECTOR.runnerKey.publicJwk }); // another valid point
    expect(() => LoginKey.generate().decrypt(VECTOR.login, req)).toThrow(CodeError);
    refuses(VECTOR.login, { ...req, ephemeralKey: { ...req.ephemeralKey, x: req.ephemeralKey.y } }); // not on the curve
    refuses(VECTOR.login, { ...req, ephemeralKey: VECTOR.pageKey.privateJwk }); // a private key
    refuses(VECTOR.login, { ...req, ephemeralKey: { ...req.ephemeralKey, crv: 'P-384' } });
    refuses(VECTOR.login, { ...req, iv: Buffer.alloc(16).toString('base64url') });
    refuses(VECTOR.login, { ...req, iv: 'not base64url!' });
    refuses(VECTOR.login, { ...req, ciphertext: Buffer.alloc(MAX_CIPHERTEXT_BYTES + 1).toString('base64url') });
    refuses(VECTOR.login, { ...req, ciphertext: Buffer.alloc(16).toString('base64url') });
    refuses(VECTOR.login, { ...req, ciphertext: 123 });
    refuses(VECTOR.login, null as never);
  });

  it('a code is printable text without control keys; errors never quote the input', async () => {
    expect(checkCode('  abc#def  ')).toBe('abc#def');
    expect(checkCode('abc#def\n')).toBe('abc#def'); // pasted with its line end
    for (const bad of ['abc\rdef', 'a\tb', '\x1b[2J', 'ä', '', ' '.repeat(3), 'x'.repeat(1025)]) expect(() => checkCode(bad)).toThrow(CodeError);
    const key = LoginKey.generate();
    try {
      key.decrypt('lg', await pageEncrypt(key.publicJwk, 'lg', 'SECRETabc\u0007'));
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain('SECRET');
    }
  });
});

describe('pseudo-terminal', () => {
  it('runs the command in a terminal with a wide window, passes input, returns the exit code', async () => {
    // The prompt comes only once the terminal is raw, so that it means "ready": input typed before
    // that would be read in the terminal's normal mode, which turns the Enter key into a newline.
    const script = "process.stdin.setRawMode(true); process.stdin.once('data', (d) => { process.stdout.write(`\\ngot=${JSON.stringify(d.toString())}\\n`); process.exit(7); }); process.stdout.write(`tty=${process.stdin.isTTY && process.stdout.isTTY} cols=${process.stdout.columns}\\n> `);";
    const pty = new Pty(process.execPath, ['-e', script], { env: process.env, cwd: RUNNER_DIR });
    let out = '';
    pty.onData((t) => (out += t));
    await until(() => out.includes('> '), 10_000, 'prompt');
    pty.write('code#1\r');
    const exit = await pty.done;
    expect(exit.code).toBe(7);
    expect(screenText(out)).toContain('tty=true cols=1000');
    expect(screenText(out)).toContain('got="code#1\\r"');
  });

  it('stop() ends a CLI that keeps running, with its terminal', async () => {
    const pty = new Pty(process.execPath, ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);"], { env: process.env, cwd: RUNNER_DIR, graceMs: 300 });
    let out = '';
    pty.onData((t) => (out += t));
    await until(() => out.includes('ready'), 10_000, 'ready');
    await pty.stop();
    expect(pty.running).toBe(false);
  });

  it('reads links like a person would: escape sequences removed, OSC 8 hyperlinks kept, cursor moves as line ends', () => {
    const screen = screenText('\x1b[1mOpen\x1b[22m \x1b]8;;https://claude.com/cai/oauth/authorize?a=1&b=2\x07\x1b[34mhttps://claude.com/cai/oauth/authorize?a=1&b=2\x1b[39m\x1b]8;;\x07.\r\n\x1b[2K\x1b[1Gnext\x1b[5;1Hline');
    expect(findUrls(screen)).toEqual(['https://claude.com/cai/oauth/authorize?a=1&b=2', 'https://claude.com/cai/oauth/authorize?a=1&b=2']);
    expect(screen).toContain('\nnext\nline');
    expect(findUrls('see (https://auth.openai.com/codex/device), then')).toEqual(['https://auth.openai.com/codex/device']);
  });
});
