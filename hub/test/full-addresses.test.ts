// How a person and a tile are named across servers (rules/addresses.ts), by the cases every language
// is held to (docs/test-vectors/addresses.json).

import fs from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import {
  isAccountNumber,
  parsePersonAddress,
  parseServerName,
  parseTileAddress,
  personAddress,
  serverNameOf,
  tileAddress,
  type PersonAddress,
  type TileAddress,
} from '@tilee/rules/addresses';
import { serverName } from '../src/config.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createWorld } from './world.ts';

afterAll(removeTempDirs);

const cases = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/addresses.json', import.meta.url), 'utf8')) as {
  own: string;
  origins: [string, string][];
  servers: [string, string | null][];
  persons: [string, PersonAddress | null][];
  tiles: [string, TileAddress | null][];
  numbers: [string, boolean][];
};

describe('full addresses', () => {
  it('a server is named by its public address, and that name reads as itself', () => {
    for (const [origin, name] of cases.origins) {
      expect(serverNameOf(origin), origin).toBe(name);
      expect(parseServerName(name), name).toBe(name);
    }
  });

  it('a server has one name, however it is typed; what a URL would read as another host is none', () => {
    for (const [typed, name] of cases.servers) expect(parseServerName(typed), typed).toBe(name);
  });

  it('a person is read with and without a server, and their own server is the short address', () => {
    for (const [typed, person] of cases.persons) expect(parsePersonAddress(typed, cases.own), typed).toEqual(person);
  });

  it('a tile is read with and without a server; an own tile’s bare name is no address', () => {
    for (const [typed, tile] of cases.tiles) expect(parseTileAddress(typed, cases.own), typed).toEqual(tile);
  });

  it('what is written reads back as the same person and tile', () => {
    for (const [, person] of cases.persons) if (person) expect(parsePersonAddress(personAddress(person.handle, person.server), cases.own)).toEqual(person);
    for (const [, tile] of cases.tiles) if (tile) expect(parseTileAddress(tileAddress(tile.owner, tile.server, tile.widget), cases.own)).toEqual(tile);
    expect(personAddress('anna', 'tilee.example')).toBe('anna@tilee.example');
    expect(tileAddress('anna', 'tilee.example', 'budget')).toBe('@anna@tilee.example/budget');
    expect(tileAddress('anna', null, 'budget')).toBe('@anna/budget');
  });

  it('an account’s number is 15 digits as text, and nothing else', () => {
    for (const [text, is] of cases.numbers) expect(isAccountNumber(text), JSON.stringify(text)).toBe(is);
    expect(isAccountNumber(482177305591043)).toBe(false);
  });
});

describe('an account and its handle', () => {
  it('a handle finds its account, a person’s and a page account’s, and no other text does; whoever has it later is somebody else', async () => {
    const world = await createWorld({ config: { publicOrigin: 'https://tilee.example' } });
    try {
      const { accounts, db } = world.hub.context.server!;
      world.addUser('alice');
      expect(accounts.createPageAccount('garden', 'The garden', idFor('alice'), 5).ok).toBe(true);
      expect(accounts.byHandle('alice')).toMatchObject({ handle: 'alice', kind: 'person' });
      expect(accounts.byHandle('garden')).toMatchObject({ handle: 'garden', kind: 'page' });
      expect(accounts.user(accounts.byHandle('garden')!.id)).toEqual(accounts.byHandle('garden'));
      for (const none of ['nobody', '@alice', 'Alice', '']) expect(accounts.byHandle(none), none).toBeNull();
      expect(serverName(world.hub.config)).toBe('tilee.example');
      db.prepare("DELETE FROM users WHERE handle = 'alice'").run();
      expect(accounts.byHandle('alice')).toBeNull();
    } finally {
      await world.close();
    }
  });

  it('a request that ends a share reads a name as the one that began it, and never passes over somebody', async () => {
    const world = await createWorld();
    try {
      for (const handle of ['alice', 'bob']) world.addUser(handle);
      const { sharing } = world.hub.context.server!;
      const list = (await world.api<{ id: string }>('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
      expect((await world.api('PUT', `/api/lists/${list}/members/@Bob`, { as: 'alice' })).status).toBe(200);
      expect(sharing.members(idFor('alice'), list)).toEqual([idFor('bob')]);
      expect((await world.api('DELETE', `/api/lists/${list}/members/@Bob`, { as: 'alice' })).status).toBe(200);
      expect(sharing.members(idFor('alice'), list)).toEqual([]);
    } finally {
      await world.close();
    }
  });
});
