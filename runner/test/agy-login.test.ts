// The program that tells whether the Antigravity CLI's login file holds a
// login and removes it on a sign-out (runner/exec/board-agy-login), on one machine. It answers only
// with a state and a fixed word, never with anything of the file, and follows no link. In the image
// it runs as agy through the agy service (containers.test.ts, "the real agy").

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RUNNER_DIR, cleanupTmp, tmpDir } from './helpers.ts';

afterEach(() => cleanupTmp());

const HELPER = path.join(RUNNER_DIR, 'exec', 'board-agy-login');
const python = process.env.BOARD_PYTHON ?? 'python3';
const REFRESH = 'STAND-IN-refresh-0123456789abcdef';
const ACCESS = 'STAND-IN-access-fedcba9876543210';

function helper(what: 'status' | 'sign-out', home: string) {
  const r = spawnSync(python, ['-I', '-B', HELPER, what, '--home', home], { encoding: 'utf8', timeout: 10_000 });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, raw: `${r.stdout}${r.stderr}` };
}

const folderOf = (home: string) => path.join(home, '.gemini', 'antigravity-cli');
const fileOf = (home: string) => path.join(folderOf(home), 'antigravity-oauth-token');

function writeLogin(home: string, content: string | object): void {
  fs.mkdirSync(folderOf(home), { recursive: true, mode: 0o700 });
  fs.writeFileSync(fileOf(home), typeof content === 'string' ? content : JSON.stringify(content), { mode: 0o600 });
}

const GOOD = { auth_method: 'consumer', token: { access_token: ACCESS, token_type: 'Bearer', refresh_token: REFRESH, expiry: '2030-01-01T00:00:00Z' }, other: 'kept' };

describe("Antigravity's login file", () => {
  it('is executable and runs with the image\'s Python', () => {
    expect(fs.statSync(HELPER).mode & 0o111).toBeTruthy();
    expect(fs.readFileSync(HELPER, 'utf8').split('\n')[0]).toBe('#!/usr/bin/python3 -IB');
  });

  it('signed in: a refresh token that is not empty; the answer has a stamp and nothing of the file', () => {
    const home = tmpDir('agy-home-');
    writeLogin(home, GOOD);
    const r = helper('status', home);
    expect(r.code, r.raw).toBe(0);
    expect(r.out).toEqual({ state: 'signed-in', stamp: expect.stringMatching(/^[0-9a-f]{16}$/) });
    for (const secret of [REFRESH, ACCESS, 'consumer', 'Bearer', 'kept']) expect(r.raw).not.toContain(secret);
    // Another login (written anew) has another stamp; the same file keeps its own.
    expect(helper('status', home).out.stamp).toBe(r.out.stamp);
    fs.rmSync(fileOf(home));
    writeLogin(home, { ...GOOD, token: { ...GOOD.token, refresh_token: `${REFRESH}-2` } });
    expect(helper('status', home).out.stamp).not.toBe(r.out.stamp);
  });

  it('signed out: no file, no folder, a file whose token was taken out by a sign-out in a session, an empty refresh token', () => {
    const home = tmpDir('agy-home-');
    expect(helper('status', home).out).toEqual({ state: 'signed-out', why: 'no-file' });
    fs.mkdirSync(path.join(home, '.gemini'));
    expect(helper('status', home).out).toEqual({ state: 'signed-out', why: 'no-file' });
    for (const login of [{ auth_method: 'consumer' }, { auth_method: 'consumer', token: null }, { token: { access_token: ACCESS, token_type: 'Bearer', expiry: 'x' } }, { token: { refresh_token: '' } }, { token: { refresh_token: '   ' } }, { token: { refresh_token: null } }]) {
      writeLogin(home, login);
      const r = helper('status', home);
      expect(r.out, JSON.stringify(login)).toEqual({ state: 'signed-out', why: 'no-refresh-token' });
      expect(r.raw).not.toContain(ACCESS);
    }
  });

  it('a form it does not know is reported as unknown, never as signed in: not JSON, not an object, other types, too big', () => {
    const home = tmpDir('agy-home-');
    const cases: Array<[string, string]> = [
      ['{"token": {"refresh_token": "abc"', 'not-json'],
      ['\xff\xfe not text', 'not-json'],
      ['["refresh_token"]', 'not-an-object'],
      ['"a string"', 'not-an-object'],
      ['{"token": "abc"}', 'token-not-an-object'],
      ['{"token": {"refresh_token": 42}}', 'refresh-token-not-text'],
      [JSON.stringify({ token: { refresh_token: 'x' }, pad: 'x'.repeat(70 * 1024) }), 'too-big'],
    ];
    for (const [content, why] of cases) {
      writeLogin(home, content);
      expect(helper('status', home).out, why).toEqual({ state: 'unknown', why });
    }
  });

  it('follows no link: in place of the file, of its folder, of the folder above; nor a folder or a pipe in place of the file', () => {
    const home = tmpDir('agy-home-');
    const elsewhere = tmpDir('agy-elsewhere-');
    // A complete login elsewhere, which a link would lead to.
    writeLogin(elsewhere, GOOD);
    fs.mkdirSync(folderOf(home), { recursive: true });
    fs.symlinkSync(fileOf(elsewhere), fileOf(home));
    expect(helper('status', home).out).toEqual({ state: 'unknown', why: 'link' });
    fs.rmSync(path.join(home, '.gemini'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini'));
    fs.symlinkSync(folderOf(elsewhere), folderOf(home));
    expect(helper('status', home).out).toEqual({ state: 'unknown', why: 'link' });
    fs.rmSync(path.join(home, '.gemini'), { recursive: true });
    fs.symlinkSync(path.join(elsewhere, '.gemini'), path.join(home, '.gemini'));
    expect(helper('status', home).out).toEqual({ state: 'unknown', why: 'link' });
    fs.unlinkSync(path.join(home, '.gemini'));
    // A folder, a pipe (which must not block it), a file in place of a folder.
    fs.mkdirSync(fileOf(home), { recursive: true });
    expect(helper('status', home).out).toEqual({ state: 'unknown', why: 'not-a-file' });
    fs.rmdirSync(fileOf(home));
    expect(spawnSync('mkfifo', [fileOf(home)]).status).toBe(0);
    expect(helper('status', home).out).toEqual({ state: 'unknown', why: 'not-a-file' });
    fs.rmSync(path.join(home, '.gemini'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini'), 'not a folder');
    expect(helper('status', home).out).toEqual({ state: 'unknown', why: 'not-a-folder' });
    // The login elsewhere was only looked at through no link at all.
    expect(JSON.parse(fs.readFileSync(fileOf(elsewhere), 'utf8'))).toEqual(GOOD);
  });

  it('sign-out removes that one file, and nothing else; a second sign-out finds nothing', () => {
    const home = tmpDir('agy-home-');
    writeLogin(home, GOOD);
    fs.writeFileSync(path.join(folderOf(home), 'settings.json'), '{}');
    const r = helper('sign-out', home);
    expect(r.code, r.raw).toBe(0);
    expect(r.out).toEqual({ removed: true });
    expect(fs.existsSync(fileOf(home))).toBe(false);
    expect(fs.readFileSync(path.join(folderOf(home), 'settings.json'), 'utf8')).toBe('{}');
    expect(helper('status', home).out).toEqual({ state: 'signed-out', why: 'no-file' });
    expect(helper('sign-out', home).out).toEqual({ removed: false });
    expect(helper('sign-out', tmpDir('agy-empty-')).out).toEqual({ removed: false });
  });

  it('sign-out removes a link in place of the file or of a folder on the way, never what it points to', () => {
    const home = tmpDir('agy-home-');
    const elsewhere = tmpDir('agy-elsewhere-');
    writeLogin(elsewhere, GOOD);
    fs.mkdirSync(folderOf(home), { recursive: true });
    fs.symlinkSync(fileOf(elsewhere), fileOf(home));
    expect(helper('sign-out', home).out).toEqual({ removed: true });
    expect(fs.existsSync(fileOf(home))).toBe(false);
    fs.rmSync(path.join(home, '.gemini'), { recursive: true });
    fs.symlinkSync(path.join(elsewhere, '.gemini'), path.join(home, '.gemini'));
    expect(helper('sign-out', home).out).toEqual({ removed: true });
    expect(fs.existsSync(path.join(home, '.gemini'))).toBe(false);
    expect(helper('status', home).out).toEqual({ state: 'signed-out', why: 'no-file' });
    // The targets are as they were.
    expect(JSON.parse(fs.readFileSync(fileOf(elsewhere), 'utf8'))).toEqual(GOOD);
  });

  it('sign-out refuses a folder in place of the file, and a home that is a link', () => {
    const home = tmpDir('agy-home-');
    fs.mkdirSync(fileOf(home), { recursive: true });
    const r = helper('sign-out', home);
    expect(r.code).toBe(3);
    expect(r.raw).toContain('is a folder, not a login');
    expect(fs.statSync(fileOf(home)).isDirectory()).toBe(true);
    const linked = path.join(tmpDir('agy-up-'), 'home');
    fs.symlinkSync(home, linked);
    expect(helper('status', linked).code).toBe(3);
    expect(helper('sign-out', linked).code).toBe(3);
  });

  it('takes no other request', () => {
    const r = spawnSync(python, ['-I', '-B', HELPER, 'show'], { encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(spawnSync(python, ['-I', '-B', HELPER, 'status', '--print'], { encoding: 'utf8' }).status).toBe(2);
  });
});

describe("what agy's exec service passes on", () => {
  it('the file-storage setting and the SSH variable reach agy; nothing else new does', () => {
    const env = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', SSH_CONNECTION: 'board', BOARD_TOKEN: 'bw_x', OPENAI_API_KEY: 'sk-x', ANTHROPIC_API_KEY: 'sk-y', GEMINI_API_KEY: 'g-key' };
    const r = spawnSync(python, ['-I', '-B', '-c', [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(path.join(RUNNER_DIR, 'exec'))})`,
      'import board_exec as b',
      `env = json.loads(${JSON.stringify(JSON.stringify(env))})`,
      'print(json.dumps({s: b.filter_env(s, env) for s in ("agy", "work", "claude")}, sort_keys=True))',
    ].join('\n')], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout);
    // agy keeps its own vendor's key, never another's or the token.
    expect(out.agy).toEqual({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', GEMINI_API_KEY: 'g-key', SSH_CONNECTION: 'board' });
    expect(out.work).toEqual({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', SSH_CONNECTION: 'board' });
    expect(out.claude).toEqual({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true', ANTHROPIC_API_KEY: 'sk-y', SSH_CONNECTION: 'board' });
  });
});
