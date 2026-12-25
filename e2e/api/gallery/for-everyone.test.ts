// Sharing a tile with everyone: the folder that is made of an entry of one's own, as a gallery holds its
// ideas. It is made from what the library has and the person typed, says nothing of the server or of who
// they are there, and is what a server lists that follows the gallery. What a gallery would not take is
// said before it is proposed.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { Following, type Folder } from '../support/galleries.ts';
import { ForEveryone, TYPED } from '../support/gallery-account.ts';
import { TALLY_PAGE, tally } from '../support/library.ts';
import { GALLERY_PROPOSAL_CONSENT_TEXT, GALLERY_PROPOSAL_CONSENT_VERSION } from '../support/types.ts';

let here: ForEveryone;
beforeEach(async () => {
  here = await ForEveryone.start();
});
afterEach(() => here.close());

const PLAYBOOK = '# Tally\n\nThe tile counts taps. For the count of a day run `tally-count --day 2026-12-01`.\n';

describe('the folder of an idea', () => {
  it('has the files as the library holds them, and a card of what the person typed; the host hears nothing of it', async () => {
    const entry = await here.offers();
    await here.world.settled();
    const asked = here.host.seen.length;
    const { name, files, hash, project } = await here.folder(entry);
    expect([name, hash, project]).toEqual(['tap-tally', expect.stringMatching(/^[0-9a-f]{64}$/), null]);
    const [card, ...own] = files;
    expect(own).toEqual(tally());
    expect(card!.path).toBe('idea.json');
    const { version, credit, en, de, tags } = TYPED;
    expect(JSON.parse(card!.content)).toEqual({ version, size: { w: 3, h: 2 }, tags, credit, licence: 'Apache-2.0', en, de });
    const all = files.map(({ content }) => content).join('\n');
    for (const word of ['alice', 'Alice Example', 'localhost', entry.id]) expect(all, word).not.toContain(word);
    await here.world.settled();
    expect(here.host.seen).toHaveLength(asked);
  });

  it('is what a server lists that follows the gallery, with the same files, and with the assistant’s instructions marked', async () => {
    const { name, files } = await here.folder(await here.offers('tally', tally({ 'playbook.md': PLAYBOOK })));
    expect(files.at(-1)).toEqual({ path: 'playbook.md', content: PLAYBOOK });
    const other = await Following.start({ follows: 'product', published: true });
    try {
      other.product.publish({ [name]: Object.fromEntries(files.map(({ path, content }) => [path, content])) as Folder });
      await other.asks();
      const id = other.product.entry(name);
      expect((await other.ideas()).find((idea) => idea.id === id)).toMatchObject({ title: TYPED.en.title, by: { name: TYPED.credit }, playbook: true });
      const { body } = await other.world.api('GET', `/api/library/${id}`, { as: 'bob' });
      // The page as it was made; widget.json as it is taken, with the card's words.
      const [page, manifest] = body.files;
      expect([body.files.length, page, body.example]).toEqual([2, { path: 'index.html', content: TALLY_PAGE }, { count: 3 }]);
      expect(JSON.parse(manifest.content)).toEqual({ ...JSON.parse(files.find(({ path }) => path === 'widget.json')!.content), en: TYPED.en, de: TYPED.de });
    } finally {
      await other.close();
    }
  });

  it('is made for the entry’s owner alone, after the consent of today, and with a name to be credited by or none', async () => {
    const entry = await here.offers();
    const old = await here.tryFolder(entry, { consent: '0' });
    expect([old.status, codeOf(old), old.body.consent]).toEqual([409, 'consent_outdated', expect.objectContaining({ version: GALLERY_PROPOSAL_CONSENT_VERSION, text: GALLERY_PROPOSAL_CONSENT_TEXT })]);
    for (const credit of ['alice@example.org', '@alice', 'https://alice.example.org', 'alice.example.org', `A${'n'.repeat(70)}`, 'Ann\u202eredit']) {
      const refused = await here.tryFolder(entry, { credit });
      expect([refused.status, codeOf(refused)], credit).toEqual([400, 'invalid_credit']);
    }
    expect((await here.tryFolder(entry, { credit: null })).status).toBe(201);
    expect((await here.tryFolder(entry, { name: 'Not A Name' })).status).toBe(400);
    expect((await here.tryFolder(entry, {}, { as: 'bob' })).status).toBe(404);
    expect((await here.tryFolder(entry, {}, { token: 'alice' })).status).toBe(403);
  });

  it('that a gallery would not take is shown with what is wrong with it, and has no hash to propose it by', async () => {
    const entry = await here.offers();
    const refusals = async (own: typeof entry, typed = {}) => {
      const { status, body } = await here.tryFolder(own, typed);
      expect([status, body.error.code, body.hash]).toEqual([422, 'not_shareable', undefined]);
      expect(body.files).not.toHaveLength(0);
      return body.problems;
    };
    expect(await refusals(entry, { en: { title: 'Tap tally', description: 'Write to alice.miller@example.org for more.' } })).toMatchObject([{ file: 'idea.json', reason: 'email' }]);
    const fetching = await here.offers('fetching', tally({ 'index.html': TALLY_PAGE.replace('<p ', '<p data-x="fetch(1)" ') }));
    expect(await refusals(fetching)).toMatchObject([{ file: 'index.html', line: 1, reason: 'page' }]);
    const taken = await here.offers('taken', tally({}, { from: { entry: 'st_todo', version: 1, by: 'Tilee' } }));
    expect(await refusals(taken)).toMatchObject([{ reason: 'from' }]);
  });
});
