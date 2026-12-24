// The operator's imprint, the hub's side: the setting and the start's refusals, the address without
// a session, what every page is told of the server's texts, the start's lines in the log, and the
// reserved handles. The page's side is e2e/tests/imprint.spec.ts.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { loadConfig, OPERATOR_FILE_MAX_BYTES, type HubConfig } from '../src/config.ts';
import { IMPRINT_ADDRESSES, isReservedHandle, RESERVED_HANDLES } from '../src/shared/types.ts';
import { freePort, idFor, removeTempDirs, tempDir } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.ts');
const IMPRINT = '# Imprint\n\nYour name\nStreet and number\n\n<script>alert(1)</script> **not bold** [a link](https://example.org/contact)\n';

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

/** A file of `text` in a folder of its own. */
async function fileOf(text: string | Buffer, name = 'imprint.md'): Promise<string> {
  const file = path.join(await tempDir('hub-imprint-'), name);
  fs.writeFileSync(file, text);
  return file;
}

async function start(config: Partial<HubConfig> = {}, dataDir?: string): Promise<World> {
  world = await createWorld({ config, dataDir });
  return world;
}

describe('IMPRINT_FILE', () => {
  it('is read in server mode only; empty is none; a file the hub can read is taken', async () => {
    const file = await fileOf(IMPRINT);
    expect(loadConfig({ MODE: 'server' }, []).imprintFile).toBeNull();
    expect(loadConfig({ MODE: 'server', IMPRINT_FILE: '' }, []).imprintFile).toBeNull();
    expect(loadConfig({ MODE: 'server', IMPRINT_FILE: '  ' }, []).imprintFile).toBeNull();
    expect(loadConfig({ MODE: 'server', IMPRINT_FILE: file }, []).imprintFile).toBe(file);
    expect(loadConfig({ MODE: 'server', IMPRINT_FILE: ` ${file} ` }, []).imprintFile).toBe(file);
    // A local hub has no operator and no accounts: the setting is not read, not even a wrong one.
    expect(loadConfig({ IMPRINT_FILE: '/nonexistent/imprint.md' }, []).imprintFile).toBeNull();
  });

  it('a file that cannot be read, or that is larger than the privacy notice may be, stops the start with the reason', async () => {
    expect(() => loadConfig({ MODE: 'server', IMPRINT_FILE: '/nonexistent/imprint.md' }, [])).toThrow("IMPRINT_FILE /nonexistent/imprint.md cannot be read by the hub's user (ENOENT)");
    const dir = await tempDir('hub-imprint-dir-');
    expect(() => loadConfig({ MODE: 'server', IMPRINT_FILE: dir }, [])).toThrow(`IMPRINT_FILE ${dir} cannot be read by the hub's user (not a file)`);
    const largest = await fileOf(Buffer.alloc(OPERATOR_FILE_MAX_BYTES, 'a'));
    expect(loadConfig({ MODE: 'server', IMPRINT_FILE: largest }, []).imprintFile).toBe(largest);
    const oversized = await fileOf(Buffer.alloc(OPERATOR_FILE_MAX_BYTES + 1, 'a'));
    expect(() => loadConfig({ MODE: 'server', IMPRINT_FILE: oversized }, [])).toThrow(`IMPRINT_FILE ${oversized} has more than 256 KB`);
    // The privacy notice has the same limit, and the same words.
    expect(() => loadConfig({ MODE: 'server', PRIVACY_FILE: oversized }, [])).toThrow(`PRIVACY_FILE ${oversized} has more than 256 KB`);
    if (process.getuid?.() !== 0) {
      // Root reads any file; everyone else is refused this one.
      const locked = await fileOf(IMPRINT);
      fs.chmodSync(locked, 0o000);
      expect(() => loadConfig({ MODE: 'server', IMPRINT_FILE: locked }, [])).toThrow(`IMPRINT_FILE ${locked} cannot be read by the hub's user (EACCES)`);
    }
  });

  it('the hub itself does not start with such a file, and says why; with a good one its start names the file', async () => {
    const dir = await tempDir('hub-imprint-main-');
    const env = async (file: string) => ({ ...process.env, MODE: 'server', DATA_DIR: path.join(dir, 'data'), PORT: String(await freePort()), WIDGET_PORT: String(await freePort()), IMPRINT_FILE: file });
    const oversized = await fileOf(Buffer.alloc(OPERATOR_FILE_MAX_BYTES + 1, 'a'));
    for (const [file, reason] of [
      [oversized, 'has more than 256 KB'],
      ['/nonexistent/imprint.md', "cannot be read by the hub's user (ENOENT)"],
    ] as const) {
      const refused = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env: await env(file), encoding: 'utf8', timeout: 30_000 });
      expect(refused.status, file).toBe(1);
      expect(refused.stderr.trim()).toBe(`Configuration error: IMPRINT_FILE ${file} ${reason}`);
      expect(refused.stdout).not.toMatch(/Board/);
    }

    const good = await fileOf(IMPRINT);
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env: await env(good), stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
      const deadline = Date.now() + 20_000;
      while (!out.includes('  Data ') && child.exitCode === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      expect(out).toContain(`  Imprint    ${good}\n`);
    } finally {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      await exited;
    }
  });
});

describe('the address and what every page is told', () => {
  it('with a file: its text as written, to anyone without a session, and the options say so', async () => {
    await start({ imprintFile: await fileOf(IMPRINT) });
    const answer = await world!.api('GET', '/api/imprint');
    expect(answer.status).toBe(200);
    // Markup and all: the page shows it as text (Markdown.tsx), the hub changes nothing.
    expect(answer.body).toEqual({ text: IMPRINT });
    expect((await world!.api('GET', '/api/signin/options')).body).toMatchObject({ imprint: true, privacy: false });
    // A session changes nothing, and nothing is started for it.
    world!.addUser('anna');
    expect((await world!.api('GET', '/api/imprint', { as: 'anna' })).body).toEqual({ text: IMPRINT });
    // A token of the board is refused there, as on every path that needs no sign-in, the privacy notice's too.
    for (const path of ['/api/imprint', '/api/privacy']) expect((await world!.api('GET', path, { token: 'anna' })).body.error.code, path).toBe('token_not_allowed');
  });

  it('read once at start: a change of the file shows after a restart', async () => {
    const file = await fileOf(IMPRINT);
    const first = await start({ imprintFile: file });
    fs.writeFileSync(file, '# Imprint\n\nSomeone else\n');
    expect((await first.api('GET', '/api/imprint')).body).toEqual({ text: IMPRINT });
    await first.close();
    world = null;
    const second = await start({ imprintFile: file }, first.dataDir);
    expect((await second.api('GET', '/api/imprint')).body).toEqual({ text: '# Imprint\n\nSomeone else\n' });
  });

  it('without a file: 404 no_imprint, without a session too, and the options say there is none', async () => {
    await start();
    const answer = await world!.api('GET', '/api/imprint');
    expect(answer.status).toBe(404);
    expect(answer.body.error.code).toBe('no_imprint');
    world!.addUser('anna');
    expect((await world!.api('GET', '/api/imprint', { as: 'anna' })).body.error.code).toBe('no_imprint');
    expect((await world!.api('GET', '/api/signin/options')).body).toMatchObject({ imprint: false, privacy: false });
  });

  it('beside the privacy notice: each flag says whether its own text is there', async () => {
    await start({ imprintFile: await fileOf(IMPRINT), privacyFile: await fileOf('# Privacy\n', 'privacy.md') });
    expect((await world!.api('GET', '/api/signin/options')).body).toMatchObject({ imprint: true, privacy: true });
    expect((await world!.api('GET', '/api/privacy')).body).toEqual({ text: '# Privacy\n' });
    expect((await world!.api('GET', '/api/imprint')).body).toEqual({ text: IMPRINT });
  });
});

describe('the start says what the operator is to know', () => {
  const NONE = "imprint.none: anyone may register here (REGISTRATION=open) and IMPRINT_FILE is not set, so no page links an imprint; whether one is needed is the operator's to know";

  it('a server open to anyone without an imprint starts, and says so at every start', async () => {
    const first = await start({ registration: 'open', workspaceMode: 'byo' });
    expect(first.log).toContain(NONE);
    expect((await first.api('GET', '/api/health')).status).toBe(200);
    await first.close();
    world = null;
    const again = await start({ registration: 'open', workspaceMode: 'byo' }, first.dataDir);
    expect(again.log).toContain(NONE);
  });

  it('with an imprint, or without open registration, it says nothing of it', async () => {
    const withImprint = await start({ registration: 'open', workspaceMode: 'byo', imprintFile: await fileOf(IMPRINT) });
    expect(withImprint.log.filter((line) => line.startsWith('imprint.'))).toEqual([]);
    await withImprint.close();
    world = null;
    for (const registration of ['invite', 'closed'] as const) {
      const closed = await start({ registration });
      expect(closed.log.filter((line) => line.startsWith('imprint.')), registration).toEqual([]);
      await closed.close();
      world = null;
    }
  });
});

describe('the addresses are the texts\'', () => {
  it('imprint and impressum are reserved handles, as privacy is', () => {
    expect(IMPRINT_ADDRESSES).toEqual(['imprint', 'impressum']);
    for (const handle of [...IMPRINT_ADDRESSES, 'privacy']) {
      expect(RESERVED_HANDLES).toContain(handle);
      expect(isReservedHandle(handle)).toBe(true);
    }
  });

  it('no new account can take one, not even one checked with allowServerHandles', async () => {
    await start();
    const accounts = world!.hub.context.server!.accounts;
    for (const handle of IMPRINT_ADDRESSES) {
      expect(accounts.handleProblem(handle)).toBe('reserved');
      expect(accounts.handleProblem(handle, { allowServerHandles: true })).toBe('reserved');
    }
    const code = accounts.createInvite(null);
    for (const handle of IMPRINT_ADDRESSES) {
      const res = await world!.api('POST', `/api/invites/${code}/accept`, { body: { handle, name: 'Someone', password: 'correct horse battery staple' } });
      expect(res.status, handle).toBe(400);
      expect(res.body.error.code).toBe('reserved_handle');
    }
    expect(world!.log.filter((line) => line.startsWith('imprint.handle'))).toEqual([]);
  });

  it('an account that already has such a handle keeps it; the address is the text\'s, and every start names the account', async () => {
    const first = await start();
    // Written directly, as no way of making an account allows such a handle.
    first.hub.context.server!.db.prepare(`INSERT INTO users (id, handle, name, password, created_at) VALUES ('${idFor('imprint')}', 'imprint', 'Imprint From Before', 'x', '2026-11-01T00:00:00Z')`).run();
    await first.close();
    world = null;
    const again = await start({ imprintFile: await fileOf(IMPRINT) }, first.dataDir);
    expect(again.log).toContain('imprint.handle: the account "imprint" has a handle that is an address of the imprint (/imprint); the address shows the imprint, and the account has no page there');
    expect(again.log.filter((line) => line.startsWith('imprint.handle'))).toHaveLength(1);
    // The account still signs in and works; its page cannot be switched on.
    again.session('imprint');
    expect((await again.api('GET', '/api/me', { as: 'imprint' })).body.user).toEqual({ handle: 'imprint', name: 'Imprint From Before' });
    const page = await again.api('PUT', '/api/me/page', { as: 'imprint', body: { enabled: true } });
    expect(page.status).toBe(409);
    expect(page.body.error.code).toBe('reserved_handle');
    expect((await again.api('GET', '/api/pages/imprint')).status).toBe(404);
  });
});
