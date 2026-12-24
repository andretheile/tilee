// What a thing of a list is called (rules/data-changes.ts), by the cases the store that tells the
// changes is held to as well (docs/test-vectors/names.json).

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nameOf, shortName } from '@tilee/rules/data-changes';

const { names } = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/names.json', import.meta.url), 'utf8')) as { names: [string, string][] };

describe('names of things', () => {
  it.each(names)('%j is %j', (text, name) => {
    expect(shortName(text)).toBe(name);
  });

  it('are what the first key that has one says, never what an object inherits', () => {
    expect(nameOf({ label: 'Label', name: 'Name', title: ' ', text: 7 })).toBe('Name');
    expect(nameOf({ amount: 5 })).toBe('');
    expect(nameOf(Object.create({ text: 'Inherited' }) as Record<string, unknown>)).toBe('');
  });
});
