// What the gallery page decides by itself (shell/src/gallery): which
// previews are live (at most 12, those near the visible part, the live ones kept), which ideas fit a
// search (every counted word, counted as the hub counts them), what each filter shows, when a take
// needs the script step and what it names, and the consent text, whose English is the hub's.

import fs from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import './as-page.ts';
import { linesOf } from '../src/gallery/OfferFile.tsx';
import { consentText, galleryProjectConsentText, galleryProposalConsentText, LOOK_CONSENTS } from '../src/gallery/consents.ts';
import { wordsOf, wordsReady } from '../src/gallery/idea-card.ts';
import { asItIs } from '../src/gallery/looks.ts';
import { canShareWithEveryone, needsScriptStep, needsTakeStep, pageFile, scriptFiles, secretsItGets } from '../src/gallery/needs.ts';
import { chooseLive } from '../src/gallery/previews.ts';
import { fixRequest, prepareRequest } from '../src/gallery/requests.ts';
import { GALLERY_PROPOSAL_CONSENT_VERSION, LIBRARY_CONSENT_VERSION, libraryStartFromLine } from '../src/gallery/rules.ts';
import { entriesFor, FILLER_WORDS, ideaMatches, ideasFor, looksFor, searchWords } from '../src/gallery/search.ts';
import { gallerySource } from '../src/gallery/words.ts';
import { changeRequest } from '../src/words/taken-tiles.ts';
import { loadGerman, setLanguage } from '../src/i18n/index.ts';
import { visibleSegments } from '../src/rules/text.ts';
import type { EntryProjectView, GalleryIdea, GalleryLook, LibraryEntry } from '../src/server/index.ts';

/** What the hub holds as the page does. */
const alike = JSON.parse(fs.readFileSync(new URL('../../docs/test-vectors/gallery.json', import.meta.url), 'utf8')) as {
  offer: { version: string; text: string };
  proposal: { version: string; text: string };
  look: { version: string; text: string };
  lookProposal: { version: string; text: string };
  project: { project: Pick<EntryProjectView, 'name' | 'package' | 'version' | 'packages' | 'hosts'>; text: string };
  filler: string[];
  searches: [string, string[]][];
};

// The German catalog is a file of its own in the page; here it is loaded once, before the first switch to German.
beforeAll(loadGerman);

afterEach(() => setLanguage('en'));

describe('live previews', () => {
  const order = Array.from({ length: 20 }, (_, i) => `c${i}`);

  it('are those near the visible part, in the page\'s order, at most 12', () => {
    expect(chooseLive(order, new Set(['c3', 'c1', 'c2']), [])).toEqual(['c1', 'c2', 'c3']);
    expect(chooseLive(order, new Set(order), [])).toEqual(order.slice(0, 12));
    expect(chooseLive(order, new Set(), ['c1', 'c2'])).toEqual([]);
  });

  it('keep the ones live already, so that scrolling a little loads no frame again', () => {
    const near = new Set(order.slice(4, 18));
    const current = order.slice(6, 18);
    expect(chooseLive(order, near, current)).toEqual(current);
    expect(chooseLive(order, near, ['c17', 'c16'])).toEqual([...order.slice(4, 14), 'c16', 'c17']);
  });

  it('never name a card the page does not show, nor more than the limit asked', () => {
    expect(chooseLive(['a', 'b'], new Set(['a', 'b', 'gone']), ['gone'])).toEqual(['a', 'b']);
    expect(chooseLive(order, new Set(order), [], 3)).toEqual(['c0', 'c1', 'c2']);
  });
});

describe('the search of the ideas by their words on the page', () => {
  const idea: GalleryIdea = { id: 'run', title: 'My running week', text: 'This week\'s runs from your sports watch.', ask: 'Show my running week from my watch.', needs: 'Your sports watch\'s account, connected' };

  it('counts words as the hub\'s search by words does, its list of filler words included', () => {
    expect([...FILLER_WORDS].sort()).toEqual([...alike.filler].sort());
    for (const [q, words] of alike.searches) expect(searchWords(q), q).toEqual(words);
  });

  it('fit when every counted word is in the title, the sentence, the request or what it needs', () => {
    expect(ideaMatches(idea, 'running')).toBe(true);
    expect(ideaMatches(idea, 'RUNNING Watch')).toBe(true);
    expect(ideaMatches(idea, 'account')).toBe(true);
    expect(ideaMatches(idea, 'running bicycle')).toBe(false);
    expect(ideaMatches(idea, 'build me something new')).toBe(true);
  });

  it('each filter shows its part: starters, the entries of people here, or the ideas', () => {
    const entry = (id: string, starter: boolean) => ({ id, starter }) as LibraryEntry;
    const entries = [entry('le_a', false), entry('st_b', true), entry('le_c', false)];
    expect(entriesFor('all', entries).map((e) => e.id)).toEqual(['le_a', 'st_b', 'le_c']);
    expect(entriesFor('starters', entries).map((e) => e.id)).toEqual(['st_b']);
    expect(entriesFor('people', entries).map((e) => e.id)).toEqual(['le_a', 'le_c']);
    expect(entriesFor('ideas', entries)).toEqual([]);
    expect(entriesFor('looks', entries)).toEqual([]);
    expect(ideasFor('starters', [idea], '')).toEqual([]);
    expect(ideasFor('people', [idea], '')).toEqual([]);
    expect(ideasFor('ideas', [idea], 'running')).toEqual([idea]);
    expect(ideasFor('all', [idea], 'cooking')).toEqual([]);
    // One that stands in the gallery as a tile already is no idea any more.
    expect(ideasFor('all', [idea, { ...idea, id: 'made' }], '', new Set(['made']))).toEqual([idea]);
  });
});

describe('the script step of a take', () => {
  it('is for another person\'s entry with a script, never for a starter or one\'s own', () => {
    expect(needsScriptStep({ hasScript: true, starter: false, mine: false })).toBe(true);
    expect(needsScriptStep({ hasScript: true, starter: true, mine: false })).toBe(false);
    expect(needsScriptStep({ hasScript: true, starter: false, mine: true })).toBe(false);
    expect(needsScriptStep({ hasScript: false, starter: false, mine: false })).toBe(false);
  });

  it("is for another person's entry with a script or without, which shows its page to read", () => {
    expect(needsTakeStep({ starter: false, mine: false })).toBe(true);
    expect(needsTakeStep({ starter: true, mine: false })).toBe(false);
    expect(needsTakeStep({ starter: false, mine: true })).toBe(false);
    expect(pageFile([{ path: 'widget.json', content: '{}' }, { path: 'index.html', content: '<p>x</p>' }])?.content).toBe('<p>x</p>');
  });

  it('shows the scripts alone, and names of the secrets they declare those the taker has set', () => {
    const files = [
      { path: 'index.html', content: '<p>x</p>' },
      { path: 'widget.json', content: '{}' },
      { path: 'refresh.mjs', content: 'r' },
      { path: 'connect.py', content: 'c' },
    ];
    expect(scriptFiles(files).map((f) => f.path)).toEqual(['refresh.mjs', 'connect.py']);
    expect(secretsItGets(['STRAVA_TOKEN', 'STRAVA_SECRET'], ['OTHER', 'STRAVA_SECRET'])).toEqual(['STRAVA_SECRET']);
    expect(secretsItGets(['STRAVA_TOKEN'], [])).toEqual([]);
  });

  it('shows a file\'s lines as its numbers count them', () => {
    expect(linesOf('a\nb\n')).toEqual(['a', 'b']);
    expect(linesOf('a\r\nb')).toEqual(['a', 'b']);
    expect(linesOf('')).toEqual(['']);
  });
});

describe('the consent of the offer dialog', () => {
  it('is in English the hub\'s text of its version, and in German the catalog\'s', () => {
    setLanguage('en');
    expect({ version: LIBRARY_CONSENT_VERSION, text: consentText() }).toEqual(alike.offer);
    setLanguage('de');
    expect(consentText()).toMatch(/^Ich biete /);
  });
});

describe('the looks of the gallery on the page', () => {
  const look = (over: Partial<GalleryLook>) => ({ id: 'x', version: 2, title: 'Harbour', description: 'Cool water and a warm sail.', by: 'Mira', onBoard: [], ...over }) as unknown as GalleryLook;

  it('are filtered by their words here, and shown by the filters for all and for looks', () => {
    const looks = [look({}), look({ id: 'y', title: 'Kiosk', description: 'Loud.', by: '' })];
    const ids = (filter: Parameters<typeof looksFor>[0], q: string) => looksFor(filter, looks, q).map(({ id }) => id);
    expect(ids('all', '')).toEqual(['x', 'y']);
    expect(ids('looks', 'mira WATER')).toEqual(['x']);
    expect(ids('looks', 'garden')).toEqual([]);
    expect(ids('people', '')).toEqual([]);
  });

  it('are on the board already where one was taken as it is now and not changed since', () => {
    const taken = (version: number, changed: boolean) => asItIs(look({ onBoard: [{ name: 'harbour', version, changed }] }))?.name ?? null;
    expect([taken(2, false), taken(1, false), taken(2, true)]).toEqual(['harbour', null, null]);
  });

  it('go to others with both words in each language, or with none in German', () => {
    const text = { enTitle: ' Harbour ', enDescription: 'Cool water.', deTitle: '', deDescription: '' };
    expect(wordsReady(text)).toBe(true);
    expect(wordsOf(text)).toEqual({ en: { title: 'Harbour', description: 'Cool water.' } });
    expect(wordsReady({ ...text, deTitle: 'Hafen' })).toBe(false);
    expect(wordsReady({ ...text, enDescription: ' ' })).toBe(false);
    expect(wordsOf({ ...text, deTitle: 'Hafen', deDescription: 'Kühles Wasser.' }).de).toEqual({ title: 'Hafen', description: 'Kühles Wasser.' });
  });

  it('need two consents, each in English the hub’s text of its version, and in German the catalog’s', () => {
    const said = ({ version, text }: { version: string; text: () => string }) => ({ version, text: text() });
    setLanguage('en');
    expect(said(LOOK_CONSENTS.server)).toEqual(alike.look);
    expect(said(LOOK_CONSENTS.everyone)).toEqual(alike.lookProposal);
    setLanguage('de');
    expect(LOOK_CONSENTS.server.text()).toMatch(/^Ich teile diesen Look/);
    expect(LOOK_CONSENTS.everyone.text()).toMatch(/^Ich gebe diesen Look.*Benutzername/);
  });
});

describe('ideas of galleries on the page', () => {
  const base = { version: 1, title: 'x', description: '', tags: [], by: { name: '' }, size: 1, hasScript: false, contacts: [], wantsSecrets: [], taken: 0, mine: false, widget: 'x', offeredAt: null };
  const entries: LibraryEntry[] = [
    { ...base, id: 'le_aaaaaaaaaaaa', starter: false },
    { ...base, id: 'st_b', starter: true },
    { ...base, id: 'gi_product_c', starter: false, gallery: { id: 'product', host: null } },
    { ...base, id: 'gi_g0123456789_d', starter: false, gallery: { id: 'g0123456789', host: 'ideas.example.org' } },
  ];

  it('have a filter of their own, and are not among the people here', () => {
    expect(entriesFor('galleries', entries).map((e) => e.id)).toEqual(['gi_product_c', 'gi_g0123456789_d']);
    expect(entriesFor('people', entries).map((e) => e.id)).toEqual(['le_aaaaaaaaaaaa']);
    expect(entriesFor('all', entries)).toHaveLength(4);
  });

  it('say where they come from, and only one’s own offer can be shared with everyone', () => {
    setLanguage('en');
    expect(gallerySource({ id: 'product', host: null }, 'Tilee')).toBe('From the Tilee gallery');
    expect(gallerySource({ id: 'g0123456789', host: 'ideas.example.org' }, 'Tilee')).toBe('From the gallery at ideas.example.org');
    expect(canShareWithEveryone({ mine: true, starter: false })).toBe(true);
    expect(canShareWithEveryone({ mine: false, starter: false })).toBe(false);
    expect(canShareWithEveryone({ mine: true, starter: false, gallery: { id: 'product', host: null } })).toBe(false);
  });

  it('the consent of a proposal is in English the hub’s text of its version, and in German the catalog’s', () => {
    setLanguage('en');
    expect({ version: GALLERY_PROPOSAL_CONSENT_VERSION, text: galleryProposalConsentText() }).toEqual(alike.proposal);
    setLanguage('de');
    expect(galleryProposalConsentText()).toMatch(/^Ich gebe .*Benutzername/);
    setLanguage('en');
  });

  it('the sentence of the consent for a tile with a project names the project, its package, the number of packages (one or many alike) and the hosts; in English the hub\'s text', () => {
    const { project, text } = alike.project;
    setLanguage('en');
    expect(galleryProjectConsentText(project)).toBe(text);
    const one = { ...project, packages: project.packages.slice(0, 1) };
    expect(galleryProjectConsentText(one)).toContain('which names the package example-sync at version 1.2.0 and every package from PyPI it installs (in all: 1), each with its hashes');
    setLanguage('de');
    expect(galleryProjectConsentText(project)).toMatch(/^Damit gebe ich .*example_sync.*example-sync.*1\.2\.0.*insgesamt: 2\).*api\.example\.org, \*\.cdn\.example\.org/);
    expect(galleryProjectConsentText(one)).toContain('der das Paket example-sync in Version 1.2.0 und jedes Paket von PyPI nennt, das es installiert (insgesamt: 1), jedes mit seinen Hashes');
    setLanguage('en');
  });
});

describe('the views of files show what would hide text or turn it around', () => {
  it('cuts the text at each such character and names it by its code point; the rest stays as it is', () => {
    expect(visibleSegments('plain\ttext')).toEqual(['plain\ttext']);
    expect(visibleSegments('a\u202Eexe.gnp')).toEqual(['a', { code: 'U+202E' }, 'exe.gnp']);
    expect(visibleSegments('\u200B\u200Dx\u2066y\u2069')).toEqual([{ code: 'U+200B' }, { code: 'U+200D' }, 'x', { code: 'U+2066' }, 'y', { code: 'U+2069' }]);
    expect(visibleSegments('bom\uFEFF soft\u00AD nul\u0000 tag\u{E0041}')).toEqual(['bom', { code: 'U+FEFF' }, ' soft', { code: 'U+00AD' }, ' nul', { code: 'U+0000' }, ' tag', { code: 'U+E0041' }]);
    expect(visibleSegments('line\u2028sep')).toEqual(['line', { code: 'U+2028' }, 'sep']);
    // Letters of every script, emoji and the ordinary spaces are no such characters.
    expect(visibleSegments('Grüße, مرحبا, こんにちは 👋🏽 a b')).toEqual(['Grüße, مرحبا, こんにちは 👋🏽 a b']);
  });
});

describe('what the page writes for a builder', () => {
  it('names a widget by its name alone, never by a text of an entry', () => {
    setLanguage('en');
    expect(changeRequest('weather-2')).toBe('Change weather-2: ');
    expect(prepareRequest('echo')).toBe('Prepare my tile widgets/echo/ for the gallery.');
    expect(fixRequest('echo')).toBe('Change the gallery copy offers/echo/ so that it can be offered: its check lists what is wrong with it.');
    expect(libraryStartFromLine('tally')).toContain('widgets/tally/');
    setLanguage('de');
    expect(changeRequest('weather-2')).toBe('Ändere weather-2: ');
  });
});
