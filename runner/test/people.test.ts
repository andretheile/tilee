// What comes from others carries the manifest's word that a tile is made to know its people
// ("people": true), and never more. The runner's take of a gallery entry and its taking of a
// source's publish write that word as it came and refuse any other form of it, whatever the hub
// sent; the switch itself is the owner's, kept by the hub with the share, and no file holds it.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePublishedWidget, type PublishTrigger } from '../src/publish.ts';
import { entryShapeProblem, parseTake } from '../src/take.ts';
import { TEMPLATE_DIR } from './helpers.ts';

const PAGE = '<!doctype html><p>chores</p>';
const entry = (manifest: Record<string, unknown>) => [
  { path: 'index.html', content: PAGE },
  { path: 'widget.json', content: JSON.stringify(manifest) },
];
const MANIFEST = { version: 1, title: 'Chores', size: { w: 4, h: 3 }, from: { entry: 'le_AAAAAAAAAAAA', version: 1, by: 'Mallory' } };

describe('a take of a gallery entry', () => {
  it('takes "people": true as the word it is, and refuses every other form of it', () => {
    expect(entryShapeProblem(entry({ ...MANIFEST, people: true }))).toBeNull();
    for (const people of ['on', 1, false, { on: true }, ['family']]) {
      expect(entryShapeProblem(entry({ ...MANIFEST, people })), JSON.stringify(people)).toMatch(/people/);
    }
    const take = parseTake({ id: 't1', type: 'library-take', entry: 'le_AAAAAAAAAAAA', version: 1, title: 'Chores', name: 'chores', avoid: [], files: entry({ ...MANIFEST, people: 'on' }), place: false });
    expect(take).toHaveProperty('error');
  });
});

describe('a widget a source publishes', () => {
  const PUBLISH: PublishTrigger = { id: 'pb_aaaaaaaaaaaaaaaa', kind: 'widget', name: 'chores', source: 'family-repo', version: 'v1', place: true };
  const published = (extra: Record<string, unknown>) =>
    Buffer.from(JSON.stringify({ files: entry({ version: 1, title: 'Chores', size: { w: 4, h: 3 }, dataVersion: 1, ...extra, from: { source: 'family-repo', version: 'v1' } }) }));

  it('keeps "people": true in the manifest it writes, and refuses any other value', () => {
    const taken = parsePublishedWidget(published({ people: true }), PUBLISH);
    if ('error' in taken) throw new Error(taken.error);
    expect(JSON.parse(taken.files.find((f) => f.path === 'widget.json')!.content)).toEqual({
      version: 1,
      title: 'Chores',
      size: { w: 4, h: 3 },
      dataVersion: 1,
      people: true,
      from: { source: 'family-repo', version: 'v1' },
    });
    for (const people of ['on', { switch: true }]) expect(parsePublishedWidget(published({ people }), PUBLISH), JSON.stringify(people)).toHaveProperty('error');
    // "viewer" is no field of a published widget.
    expect(parsePublishedWidget(published({ viewer: 'name' }), PUBLISH)).toHaveProperty('error');
  });
});

describe('the builder\'s manual on tiles that know their people', () => {
  const read = (rel: string) => fs.readFileSync(path.join(TEMPLATE_DIR, rel), 'utf8');

  it('says that a name told to a tile proves nothing, and recommends marks wherever it matters who did something', () => {
    const manual = read('manual/library.md');
    expect(manual).toContain("A name told to a tile is for showing; whoever may write a tile's data can write anything into it, so nothing in the data proves who did what.");
    expect(manual).toMatch(/Wherever it matters who did something \(a to-do ticked off, one vote each, an answer to an invitation\), use marks/);
    expect(manual).toContain('"people": true');
  });

  it('recommends no name of a viewer for votes, rotas or answers, and claims nothing about tracking', () => {
    const agents = read('AGENTS.md');
    for (const said of ['board.viewer', '1-vote-per-person', 'Assigned to me', 'silently track']) expect(agents).not.toContain(said);
  });
});
