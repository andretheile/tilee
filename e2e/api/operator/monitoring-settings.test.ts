// The settings of the port for monitoring programs. A server that would show its numbers to others than whoever runs
// it does not start, and says what is wrong without a word of a token.

import { afterEach, expect, it } from 'vitest';
import { freePort } from '../support/folders.ts';
import { TOKEN, tokenFile } from '../support/monitoring.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

const refused = async (env: Record<string, string>, why: RegExp) => {
  const error = await createWorld({ env }).then(() => 'it started', (reason: Error) => reason.message);
  expect(error, JSON.stringify(env)).toMatch(why);
  return error;
};

it('an address beyond this machine needs a token', async () => {
  for (const METRICS_HOST of ['0.0.0.0', '::', '192.168.241.14', '10.84.0.2', 'fd00::1']) await refused({ METRICS_PORT: '9464', METRICS_HOST }, /METRICS_HOST .* is not a loopback address.*METRICS_TOKEN_FILE/);
});

it('a token lies in a file, which holds one, and no message says what is in it', async () => {
  const METRICS_PORT = '9464';
  const [good, short, spaced] = [await tokenFile(TOKEN.numbers), await tokenFile('too-short-a-token'), await tokenFile(`${'a'.repeat(20)} ${'b'.repeat(20)}`)];
  for (const file of [short, spaced, `${good}-missing`]) {
    expect(await refused({ METRICS_PORT, METRICS_TOKEN_FILE: file }, new RegExp(`METRICS_TOKEN_FILE ${file}`))).not.toMatch(/too-short|aaaa/);
    expect(await refused({ METRICS_PORT, METRICS_TOKEN_FILE: good, EVENTS_TOKEN_FILE: file }, new RegExp(`EVENTS_TOKEN_FILE ${file}`))).not.toMatch(/too-short|aaaa/);
  }
  for (const kind of ['METRICS', 'EVENTS']) {
    expect(await refused({ METRICS_PORT, [`${kind}_TOKEN`]: 'x'.repeat(40) }, new RegExp(`${kind}_TOKEN is set.*${kind}_TOKEN_FILE`))).not.toContain('xxxx');
    await refused({ [`${kind}_TOKEN_FILE`]: good }, new RegExp(`${kind}_TOKEN_FILE is set without METRICS_PORT`));
  }
  await refused({ METRICS_PORT, METRICS_TOKEN_FILE: good, EVENTS_TOKEN_FILE: good }, /one of their own|a token of their own/);
});

it('the address is one of the internet protocol, and the port one that is free', async () => {
  for (const METRICS_HOST of ['localhost', '127.0.0.1 bad']) await refused({ METRICS_PORT: '9464', METRICS_HOST }, /METRICS_HOST must be an IP address/);
  for (const METRICS_PORT of ['0', '70000', 'abc']) await refused({ METRICS_PORT }, /METRICS_PORT/);
  const port = String(await freePort());
  for (const other of ['PORT', 'WIDGET_PORT']) await refused({ [other]: port, METRICS_PORT: port }, /must differ/);
});
