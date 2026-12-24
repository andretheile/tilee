// What a passkey must be: made and used by the device's owner, for this server and in the ways the operator
// allows. Whoever sends something else hears that it did not work, and nothing more.

import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { Browser, PASSWORD } from '../support/mail-world.ts';
import { createPasskeyWorld, NOT_SIGNED_IN, said, type PasskeyWorld } from '../support/passkey-world.ts';
import { AT, BE, BS, makeKey, SoftAuthenticator, UP, UV } from '../support/soft-authenticator.ts';

let world: PasskeyWorld;
afterEach(() => world.close());
const start = async (algorithms?: string, dataDir?: string) => (world = await createPasskeyWorld({ dataDir, env: { PASSKEY_ALGORITHMS: algorithms } }));

/** Why it was not added, or true. */
const why = ({ status, body }: { status: number; body: any }) => (status === 201 ? true : [status, body.error.code, body.reason]);
const refused = (reason: string) => [400, 'passkey_refused', reason];

describe('a passkey that is added', () => {
  it('was made with the person’s own check, not with a touch alone', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    expect(why(await world.adds(browser, device, { flags: UP | AT }))).toEqual(refused('not_verified'));
    expect(why(await world.adds(browser, device))).toBe(true);
    expect(said(await world.signsIn(device, { flags: UP }))).toEqual(NOT_SIGNED_IN);
    expect((await world.signsIn(device)).status).toBe(200);
  });

  it('is one that the device finds by itself; a browser that does not say is believed', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    expect(why(await world.adds(browser, device, { rk: false }))).toEqual(refused('not_discoverable'));
    expect(why(await world.adds(browser, device, { rk: null }))).toBe(true);
  });

  it('comes without anybody’s word on the device', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    const x5c = [randomBytes(300)];
    const statements: [string, Record<string, unknown>][] = [
      ['packed', { alg: -7, sig: randomBytes(70), x5c }],
      ['tpm', { ver: '2.0', x5c }],
      ['android-key', { x5c }],
      ['apple', { x5c }],
      ['fido-u2f', { x5c, sig: randomBytes(70) }],
      ['something', {}],
    ];
    for (const [fmt, statement] of statements) {
      expect([fmt, why(await world.adds(browser, device, { fmt, attStmt: new Map(Object.entries(statement)) }))]).toEqual([fmt, refused('attestation')]);
    }
    // The key's own signature is nobody's word: it is checked like the rest, and this one is wrong.
    expect(why(await world.adds(browser, device, { fmt: 'packed', attStmt: new Map(Object.entries({ alg: -7, sig: randomBytes(70) })) }))).toEqual(refused('invalid'));
  });

  it('says whether it is kept in several places, and not that it is if it may not be', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    expect(why(await world.adds(browser, device, { flags: UP | UV | AT | BS }))).toEqual(refused('invalid'));
    expect((await world.adds(browser, device, { flags: UP | UV | AT | BE | BS })).body.passkey).toMatchObject({ synced: true, fits: true, problem: null, madeFor: 'localhost', algorithm: 'ES256' });
  });

  it('is nobody else’s already, which the answer does not say', async () => {
    await start();
    const [anna, ben] = [await world.owner('anna'), await world.owner('ben')];
    const id = randomBytes(32);
    expect(why(await world.adds(anna.browser, anna.device, { id }))).toBe(true);
    expect(why(await world.adds(ben.browser, ben.device, { id }))).toEqual(refused('invalid'));
    expect((await world.signsIn(anna.device)).body.user.handle).toBe('anna');
  });
});

it('this server’s own page asked for it: no other origin, host, frame or kind of request', async () => {
  await start();
  const { browser, device } = await world.owner('anna');
  const elsewhere = [{ origin: 'http://evil.localhost:4400' }, { origin: world.widgetOrigin }, { origin: world.origin.replace('http:', 'https:') }, { crossOrigin: true }, { topOrigin: 'https://evil.example' }];
  for (const client of [...elsewhere, { type: 'webauthn.get' }]) expect([client, (await world.adds(browser, device, { client })).status]).toEqual([client, 400]);
  expect((await world.adds(browser, device, { rpId: 'evil.localhost' })).status).toBe(400);
  expect(why(await world.adds(browser, device))).toBe(true);
  for (const client of [...elsewhere, { type: 'webauthn.create' }]) expect([client, said(await world.signsIn(device, { client }))]).toEqual([client, NOT_SIGNED_IN]);
  expect(said(await world.signsIn(device, { rpId: 'evil.localhost' }))).toEqual(NOT_SIGNED_IN);
  // Whatever host a request names, it is asked for this server's.
  const asked = await world.browser().api('POST', '/api/signin/passkey/options', undefined, { 'x-forwarded-host': 'evil.example', forwarded: 'host=evil.example' });
  expect(asked.body.options.rpId).toBe('localhost');
  expect((await world.signsIn(device)).status).toBe(200);
});

describe('a sign-in that does not work', () => {
  it('is answered alike, whatever is wrong with it', async () => {
    await start();
    const [anna, ben] = [await world.owner('anna'), await world.owner('ben')];
    await world.adds(anna.browser, anna.device, { counter: 5 });
    await world.adds(ben.browser, ben.device);
    expect((await world.signsIn(anna.device)).status).toBe(200);
    const stranger = new SoftAuthenticator(world.origin);
    stranger.register({ challenge: 'x', rp: { id: 'localhost' } });
    const wrong = {
      'nobody’s passkey': await world.signsIn(stranger),
      'another key': await world.signsIn(anna.device, { signWith: makeKey() }),
      'a counter that went back': await world.signsIn(anna.device, { counter: 3 }),
      'the number of nobody': await world.signsIn(anna.device, { userHandle: randomBytes(32).toString('base64url') }),
      'the number of somebody else': await world.signsIn(anna.device, { userHandle: ben.device.credentials[0]!.userHandle }),
      'a challenge that was never given': await world.browser().api('POST', '/api/signin/passkey', { response: anna.device.signIn({ challenge: 'never-asked', rpId: 'localhost' }) }),
    };
    for (const [what, answer] of Object.entries(wrong)) expect([what, said(answer)]).toEqual([what, NOT_SIGNED_IN]);
    expect(new Set(Object.values(wrong).map(({ text }) => text)).size).toBe(1);
    // A counter that went back may be a copy of the device, of which the administrator reads.
    expect(world.logged('passkeys.counter-back')).toEqual([expect.stringMatching(/@anna passkey=pk_/)]);
    // The device goes on from where it was; its number for the person may be left out.
    expect((await world.signsIn(anna.device, { userHandle: null })).body.user.handle).toBe('anna');
  });
});

describe('the algorithms', () => {
  it('are the operator’s: without a list ES256 and EdDSA', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    expect(why(await world.adds(browser, device, { alg: 'RS256' }))).toEqual(refused('algorithm'));
    expect((await world.adds(browser, device, { alg: 'EdDSA' })).body.passkey.algorithm).toBe('EdDSA');
    expect((await world.signsIn(device)).status).toBe(200);
  });

  it('RSA, where it is on the list, has 2048 to 4096 bits and an odd exponent', async () => {
    await start('ES256,RS256');
    const { browser, device } = await world.owner('anna');
    const rsa = (n: Buffer, e = [1, 0, 1]) => new Map<number, unknown>([[1, 3], [3, -257], [-1, n], [-2, Buffer.from(e)]]);
    const modulus = (bits: number, bytes = bits / 8) => {
      const n = randomBytes(bits / 8);
      n[0]! |= 0x80;
      n[n.length - 1]! |= 1;
      return Buffer.concat([Buffer.alloc(bytes - n.length), n]);
    };
    const keys = {
      '512 bits that look like more': rsa(modulus(512, 256)),
      '1024 bits': rsa(modulus(1024)),
      '4104 bits': rsa(modulus(4104)),
    };
    for (const [what, cose] of Object.entries(keys)) expect([what, why(await world.adds(browser, device, { alg: 'RS256', cose }))]).toEqual([what, refused('key_size')]);
    // No device makes these, so whether it is the size or the key that is wrong does not matter.
    for (const e of [[1, 0, 0], [1]]) expect([e, (await world.adds(browser, device, { alg: 'RS256', cose: rsa(modulus(2048), e) })).status]).toEqual([e, 400]);
    // Larger than any key: too large a body, or a key that is refused.
    expect([400, 413]).toContain((await world.adds(browser, device, { alg: 'RS256', cose: rsa(modulus(480_000)) })).status);
    expect(await world.passkeysOf(browser)).toEqual([]);
    expect(why(await world.adds(browser, device, { alg: 'RS256', cose: rsa(modulus(4096)) }))).toBe(true);
    expect(why(await world.adds(browser, device, { alg: 'RS256', rsaBits: 2048 }))).toBe(true);
    expect((await world.signsIn(device)).status).toBe(200);
  });

  it('one that leaves the list ends the passkeys of its kind, which are listed with why', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    await world.adds(browser, device, { alg: 'EdDSA' }, 'Ed key');
    await world.pass(1000);
    await world.adds(browser, device, {}, 'EC key');
    await world.restart(undefined, { PASSKEY_ALGORITHMS: 'ES256' });
    expect((await world.passkeysOf(browser)).map(({ name, fits, problem }) => [name, fits, problem])).toEqual([
      ['Ed key', false, 'algorithm'],
      ['EC key', true, null],
    ]);
    const [ed, ec] = device.credentials;
    expect(said(await world.signsIn(device, {}, { credential: ed }))).toEqual(NOT_SIGNED_IN);
    expect((await world.signsIn(device, {}, { credential: ec })).status).toBe(200);
  });
});

describe('a client that sends what it likes', () => {
  /** The same numbers on every run, so that a failure can be made again. */
  const random = (seed: number) => () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) / 65536;

  it('gets a refusal for a body of any other shape', async () => {
    await start();
    const { browser } = await world.owner('anna');
    const shapes = ['null', [], '"x"', '1', {}, { name: 'x' }, { name: 'x', response: null }, { response: { id: 'a' } }, { name: 'x', response: { id: '!!', rawId: '!!', type: 'public-key', response: {} } }];
    for (const shape of shapes) {
      for (const path of ['/api/passkeys', '/api/signin/passkey']) {
        const { status } = await browser.api('POST', path, shape);
        expect([path, shape, status >= 400 && status < 500]).toEqual([path, shape, true]);
      }
    }
  });

  it('gets the same words for every answer that is cut short or has bits changed', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    await world.adds(browser, device);
    const next = random(7);
    const flipped = (bytes: Buffer, times: number) => {
      const changed = Buffer.from(bytes);
      for (let i = 0; i < times; i++) changed[Math.floor(next() * changed.length)]! ^= 1 << Math.floor(next() * 8);
      return changed;
    };
    const mangled = (good: string, i: number) => {
      const bytes = Buffer.from(good, 'base64url');
      return (i % 2 ? flipped(bytes, 1 + (i % 6)) : bytes.subarray(0, 1 + Math.floor(next() * (bytes.length - 1)))).toString('base64url');
    };
    const cookie = browser.cookieHeader;
    for (let i = 0; i < 40; i++) {
      // Each step from another address: the password's limits are not what is asked here.
      const from = `203.0.113.${i + 1}`;
      const { options } = (await world.api('POST', '/api/passkeys/registration', { headers: { cookie }, from, body: { password: PASSWORD } })).body;
      const good = device.register(options) as { response: { attestationObject: string } };
      const response = { ...good, response: { ...good.response, attestationObject: mangled(good.response.attestationObject, i) } };
      const { status, body } = await world.api('POST', '/api/passkeys', { headers: { cookie }, from, body: { name: 'mangled', response } });
      // Changed bits of the key or of its name are still a passkey, though not the device's.
      if (status === 201) await browser.api('DELETE', `/api/passkeys/${body.passkey.id}`);
      else expect([i, status, body.error]).toEqual([i, 400, { code: 'passkey_refused', message: expect.not.stringMatching(/cbor|asn|openssl|jwk|decode/i) }]);
    }
    for (let i = 0; i < 200; i++) {
      // Of a network of its own, as each has a share of the tries.
      const visitor = new Browser(world, `81.${i}.7.1`);
      const good = device.signIn((await visitor.api('POST', '/api/signin/passkey/options')).body.options, device.credentials[0]) as { response: Record<string, string> };
      const field = ['authenticatorData', 'signature', 'clientDataJSON'][i % 3]!;
      const response = { ...good, response: { ...good.response, [field]: mangled(good.response[field]!, i) } };
      expect([i, field, said(await visitor.api('POST', '/api/signin/passkey', { response }))]).toEqual([i, field, NOT_SIGNED_IN]);
    }
    expect((await world.signsIn(device, {}, { credential: device.credentials[0] })).status).toBe(200);
  });
});
