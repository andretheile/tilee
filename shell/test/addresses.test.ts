// How a person is named across servers (rules/addresses.ts), by the cases every language
// is held to (docs/test-vectors/addresses.json).

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isReservedHandle, parsePersonAddress, parseServerName, personAddress, type PersonAddress } from '../src/rules/addresses.ts';

const cases = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/addresses.json', import.meta.url), 'utf8')) as {
  own: string;
  origins: [string, string][];
  servers: [string, string | null][];
  persons: [string, PersonAddress | null][];
};

describe('full addresses', () => {
  it("a server's name reads as itself", () => {
    for (const [, name] of cases.origins) expect(parseServerName(name), name).toBe(name);
  });

  it('a server has one name, however it is typed; what a URL would read as another host is none', () => {
    for (const [typed, name] of cases.servers) expect(parseServerName(typed), typed).toBe(name);
  });

  it('a person is read with and without a server, and their own server is the short address', () => {
    for (const [typed, person] of cases.persons) expect(parsePersonAddress(typed, cases.own), typed).toEqual(person);
  });

  it('what is written reads back as the same person', () => {
    for (const [, person] of cases.persons) if (person) expect(parsePersonAddress(personAddress(person.handle, person.server), cases.own)).toEqual(person);
    expect(personAddress('anna', 'tilee.example')).toBe('anna@tilee.example');
  });
});

it('the handles that belong to the server have no page of a person (docs/test-vectors/handles.json)', () => {
  const { reserved } = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/handles.json', import.meta.url), 'utf8')) as { reserved: string[] };
  expect(reserved.filter((handle) => !isReservedHandle(handle))).toEqual([]);
  expect([isReservedHandle('al'), isReservedHandle('anna')]).toEqual([true, false]);
});
