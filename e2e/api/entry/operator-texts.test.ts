// The operator's imprint and privacy notice: files that anybody may read as text. The terms of use, which a
// person agrees to, are in terms.test.ts; the page's side is e2e/tests/imprint.spec.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { createLocalWorld } from '../support/local-world.ts';
import { accept, invite } from '../support/sign-up.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

const TEXT = '# Imprint\n\nYour name\nStreet and number\n\n<script>alert(1)</script> **not bold** [a link](https://example.org/contact)\n';
const LARGEST = 256 * 1024;
const OPEN = { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' };

async function fileOf(text: string): Promise<string> {
  const file = path.join(await tempDir('operator-text-'), 'text.md');
  fs.writeFileSync(file, text);
  return file;
}

describe.each([
  { setting: 'IMPRINT_FILE', name: 'imprint', without: 'no_imprint' },
  { setting: 'PRIVACY_FILE', name: 'privacy', without: 'no_privacy' },
])('$setting', ({ setting, name, without }) => {
  const start = (file?: string) => createWorld({ env: { [setting]: file } });

  it('is shown as it was written, with a session and without, and every page is told that it is there', async () => {
    const world = await start(await fileOf(TEXT));
    await world.addUser('anna');
    for (const who of [{}, { as: 'anna' }]) expect((await world.api('GET', `/api/${name}`, who)).body).toEqual({ text: TEXT });
    expect((await world.api('GET', '/api/signin/options')).body).toMatchObject({ imprint: false, privacy: false, [name]: true });
    // Refused to a token of a workspace, as every path that needs no sign-in.
    expect((await world.api('GET', `/api/${name}`, { token: 'anna' })).body.error.code).toBe('token_not_allowed');
  });

  it('is read when the server starts', async () => {
    const file = await fileOf(TEXT);
    const world = await start(file);
    fs.writeFileSync(file, 'Someone else\n');
    expect((await world.api('GET', `/api/${name}`)).body).toEqual({ text: TEXT });
    await world.restart();
    expect((await world.api('GET', `/api/${name}`)).body).toEqual({ text: 'Someone else\n' });
  });

  it('may be left out, or empty: then there is none', async () => {
    for (const nothing of [undefined, '  ']) {
      const world = await start(nothing);
      const { status, body } = await world.api('GET', `/api/${name}`);
      expect([status, body.error.code]).toEqual([404, without]);
      expect((await world.api('GET', '/api/signin/options')).body).toMatchObject({ imprint: false, privacy: false });
    }
  });

  it('that cannot be read, or is too large, stops the start with the reason', async () => {
    const folder = await tempDir('operator-text-');
    for (const [file, reason] of [
      ['/nonexistent/text.md', /cannot be read/],
      [folder, /cannot be read/],
      [await fileOf('a'.repeat(LARGEST + 1)), /has more than 256 KB/],
    ] as const) {
      const started = start(file);
      await expect(started).rejects.toThrow(reason);
      await expect(started).rejects.toThrow(`${setting} ${file} `);
    }
    const world = await start(` ${await fileOf('a'.repeat(LARGEST))} `);
    expect((await world.api('GET', `/api/${name}`)).body.text).toHaveLength(LARGEST);
    // A server without accounts has no operator: not even a wrong one is looked at.
    await createLocalWorld({ env: { [setting]: '/nonexistent/text.md' } });
  });
});

describe('a server that is open to anyone', () => {
  it('says at every start that it has no imprint, for the operator to know whether it needs one', async () => {
    const privacy = await fileOf('# Privacy\n');
    const mail = { MAIL_FROM: 'Example <no-reply@example.org>', SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_TLS: 'starttls', SMTP_USER: 'x', SMTP_PASSWORD_FILE: await fileOf('x') };
    fs.chmodSync(mail.SMTP_PASSWORD_FILE, 0o600);
    const world = await createWorld({ env: { ...OPEN, ...mail, PRIVACY_FILE: privacy } });
    expect(world.logged('imprint.none')).toEqual([expect.stringContaining('IMPRINT_FILE')]);
    await world.restart(() => void (world.log.length = 0));
    expect(world.logged('imprint.none')).toHaveLength(1);
    await world.restart(() => void (world.log.length = 0), { IMPRINT_FILE: await fileOf(TEXT) });
    expect(world.logged('imprint.')).toEqual([]);
    for (const REGISTRATION of ['invite', 'closed']) expect((await createWorld({ env: { REGISTRATION } })).logged('imprint.')).toEqual([]);
  });
});

describe('the addresses that belong to the server', () => {
  const { reserved } = JSON.parse(fs.readFileSync(new URL('../../../docs/test-vectors/handles.json', import.meta.url), 'utf8')) as { reserved: string[] };

  it('are no handles, also not for the administrator, who may take one of a workspace that is listed', async () => {
    const world = await createWorld();
    const code = await invite(world);
    expect(reserved).toEqual(expect.arrayContaining(['imprint', 'impressum', 'privacy', 'terms']));
    for (const [i, handle] of reserved.entries()) {
      const { status, body } = await world.api('POST', `/api/invites/${code}/accept`, { from: `203.0.113.${i}`, body: { handle, name: 'Someone', password: 'correct horse battery staple' } });
      // What is no handle at all is refused as that.
      const wrong = /^[a-z][a-z0-9-]{2,}$/.test(handle) ? 'reserved_handle' : expect.stringMatching(/^(reserved|invalid)_handle$/);
      expect([handle, status, body.error?.code]).toEqual([handle, 400, wrong]);
      expect([handle, (await world.tryAdmin('invite', '--handle', handle, '--take-listed')).code]).not.toEqual([handle, 0]);
    }
    expect((await accept(world, code, { handle: 'someone' })).status).toBe(201);
  });

  it('an account that has one from before keeps it, without a page; every start names it to the operator', async () => {
    const world = await createWorld({ env: { IMPRINT_FILE: await fileOf(TEXT) } });
    await world.addUser('before', 'Imprint From Before');
    // As an earlier version made it: no way to an account allows such a handle.
    await world.restart(() => void world.db.exec("UPDATE users SET handle = 'imprint' WHERE handle = 'before'"));
    expect(world.logged('imprint.handle')).toEqual([expect.stringMatching(/"?imprint"?.*\/imprint/)]);
    await world.session('imprint');
    expect((await world.api('GET', '/api/me', { as: 'imprint' })).body.user).toEqual({ handle: 'imprint', name: 'Imprint From Before' });
    const { status, body } = await world.api('PUT', '/api/me/page', { as: 'imprint', body: { enabled: true } });
    expect([status, body.error.code]).toEqual([409, 'reserved_handle']);
    expect((await world.api('GET', '/api/pages/imprint')).status).toBe(404);
  });
});
