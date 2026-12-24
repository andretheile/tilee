// How a person and a tile are named across servers (rules/addresses.ts), by the cases every language
// is held to (docs/test-vectors/addresses.json).

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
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
