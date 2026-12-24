// The file in which the operator names the providers of identities that people may sign in with.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { createLocalWorld } from '../support/local-world.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

const SECRET = 'made-up-secret-value';
const provider = (more: Record<string, unknown> = {}) => ({ id: 'example', name: 'Example ID', issuer: 'https://id.example.org', clientId: 'board', clientSecret: SECRET, ...more });
async function write(content: unknown): Promise<string> {
  const file = path.join(await tempDir('oidc-file-'), 'oidc.json');
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}
const start = (file: string, env: Record<string, string> = {}) => createWorld({ env: { OIDC_FILE: file, ...env } });

describe('OIDC_FILE', () => {
  it('names providers, each with an https address, or one on this machine for a trial', async () => {
    const world = await start(await write({ providers: [provider(), provider({ id: 'second', name: 'Second', issuer: 'https://login.example.org/tenant/v2.0', mailProven: true }), provider({ id: 'third', name: 'Third', issuer: 'http://localhost' })] }));
    expect((await world.api('GET', '/api/signin/options')).body.providers).toEqual([{ id: 'example', name: 'Example ID' }, { id: 'second', name: 'Second' }, { id: 'third', name: 'Third' }]);
    // A server without accounts has nobody to sign in: the file is not looked at.
    await createLocalWorld({ env: { OIDC_FILE: '/no/such/oidc.json' } });
  });

  it('needs a server on https, or one on this machine', async () => {
    const file = await write({ providers: [provider()] });
    for (const origin of ['https://board.example.org', 'http://127.0.0.1:4400']) await start(file, { PUBLIC_ORIGIN: origin });
    for (const origin of ['http://board.example.org', 'http://192.168.1.5:4400']) await expect(start(file, { PUBLIC_ORIGIN: origin }), origin).rejects.toThrow(/OIDC_FILE.*PUBLIC_ORIGIN.*https/);
  });

  it('with anything else in it stops the start with what to mend, and never with the secret', async () => {
    for (const [content, words] of [
      [`{ not json ${SECRET}`, /JSON/],
      [[], /"providers"/],
      [{ providers: [], more: 1 }, /"providers"/],
      [{ providers: [] }, /no provider/],
      [{ providers: Array.from({ length: 9 }, (_, i) => provider({ id: `p${i}`, issuer: `https://id${i}.example.org` })) }, /more than 8/],
      [{ providers: [provider({ extra: SECRET })] }, /field/],
      [{ providers: [provider({ id: 'Example' })] }, /"id"/],
      [{ providers: [provider({ id: 'a'.repeat(21) })] }, /"id"/],
      [{ providers: [provider({ name: '' })] }, /"name"/],
      [{ providers: [provider({ name: 'n'.repeat(41) })] }, /"name"/],
      [{ providers: [provider({ issuer: 'http://id.example.org' })] }, /"issuer"/],
      [{ providers: [provider({ issuer: 'https://id.example.org/?tenant=1' })] }, /"issuer"/],
      [{ providers: [provider({ issuer: 'https://id.example.org/#x' })] }, /"issuer"/],
      [{ providers: [provider({ issuer: 'http://192.168.1.5' })] }, /"issuer"/],
      [{ providers: [provider({ clientId: '' })] }, /"clientId"/],
      [{ providers: [provider({ clientSecret: '' })] }, /"clientSecret"/],
      [{ providers: [provider({ mailProven: 'yes' })] }, /"mailProven"/],
      [{ providers: [provider(), provider()] }, /"example".*twice/],
      [{ providers: [provider(), provider({ id: 'other' })] }, /"other".*issuer/],
    ] as [unknown, RegExp][]) {
      const refusal = await start(await write(content)).then(
        () => 'started',
        (error: Error) => error.message,
      );
      expect(refusal, JSON.stringify(content).slice(0, 80)).toMatch(words);
      expect(refusal).toContain('OIDC_FILE');
      expect(refusal).not.toContain(SECRET);
    }
    await expect(start('/no/such/oidc.json')).rejects.toThrow(/OIDC_FILE.*\/no\/such\/oidc\.json/);
  });
});
