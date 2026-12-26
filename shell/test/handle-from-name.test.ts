// The handle the two pages that make an account suggest from the name a person typed
// (shell/src/rules/handle-from-name.ts): the first name, then the whole name, in letters a handle may have.

import { describe, expect, it } from 'vitest';
import { handlesFromName } from '../src/rules/handle-from-name.ts';

describe('a handle suggested from a name', () => {
  it.each([
    ['Ann', ['ann']],
    ['Ann Example', ['ann', 'ann-example']],
    ['  ann   example ', ['ann', 'ann-example']],
    ['Jörg Weiß', ['joerg', 'joerg-weiss']],
    ['Zoë Łukasz-Ångström', ['zoe', 'zoe-lukasz-angstroem']],
    ["Siobhán O'Neil", ['siobhan', 'siobhan-oneil']],
    ['J. R. Example', ['j-r-example']],
    ['Al', []],
    ['Al Bo', ['al-bo']],
    ['Ann 😀', ['ann']],
    ['李小龙', []],
    ['', []],
  ])('%j gives %j', (name, handles) => {
    expect(handlesFromName(name)).toEqual(handles);
  });

  it('is one an account may have, however long the name', () => {
    const long = `${'Annabella '.repeat(4)}Example`;
    for (const handle of handlesFromName(long)) expect(handle).toMatch(/^[a-z0-9][a-z0-9_-]{2,39}$/);
    expect(handlesFromName('x'.repeat(60))).toEqual(['x'.repeat(40)]);
  });
});
