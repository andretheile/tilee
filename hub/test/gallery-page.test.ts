// What the gallery page decides by itself (shell/src/gallery.ts): which
// previews are live (at most 12, those near the visible part, the live ones kept), which ideas fit a
// search (every counted word, counted as the hub counts them), what each filter shows, when a take
// needs the script step and what it names, and the consent text, whose English is the hub's.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  changeRequest,
  chooseLive,
  consentText,
  canShareWithEveryone,
  entriesFor,
  FILLER_WORDS,
  galleryConsentText,
  galleryProjectConsentText,
  galleryProposalConsentText,
  gallerySource,
  zipBytes,
  fixRequest,
  ideaMatches,
  ideasFor,
  linesOf,
  needsScriptStep,
  needsTakeStep,
  pageFile,
  prepareRequest,
  scriptFiles,
  searchWords,
  secretsItGets,
  visibleSegments,
} from '../../shell/src/gallery.ts';
import { setLanguage } from '../../shell/src/i18n/index.ts';
import { wordsOf } from '../src/embed-api.ts';
import { GALLERY_CONSENT_TEXT, GALLERY_PROJECT_CONSENT_TEXT, GALLERY_PROPOSAL_CONSENT_TEXT, LIBRARY_CONSENT_TEXT, libraryStartFromLine, type GalleryIdea, type LibraryEntry } from '../src/shared/types.ts';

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

  it('counts words as the hub\'s search by words does (embed-api.ts), its list of filler words included', () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'embed-api.ts'), 'utf8');
    const block = /const FILLER = new Set\(\s*\(([\s\S]*?)\)\.split\(' '\)/.exec(source)?.[1] ?? '';
    const hub = [...block.matchAll(/'([^']*)'/g)].map((m) => m[1]).join('').split(' ');
    expect(hub.length).toBeGreaterThan(50);
    expect([...FILLER_WORDS].sort()).toEqual([...new Set(hub)].sort());
    for (const q of ['Build me a weather widget, please', 'Ein Countdown bis Weihnachten', 'to-do list for my week', 'Zähler 2026 · Strom', 'a']) {
      expect(searchWords(q), q).toEqual(wordsOf(q));
    }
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
    expect(ideasFor('starters', [idea], '')).toEqual([]);
    expect(ideasFor('people', [idea], '')).toEqual([]);
    expect(ideasFor('ideas', [idea], 'running')).toEqual([idea]);
    expect(ideasFor('all', [idea], 'cooking')).toEqual([]);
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
    expect(consentText()).toBe(LIBRARY_CONSENT_TEXT);
    setLanguage('de');
    expect(consentText()).not.toBe(LIBRARY_CONSENT_TEXT);
    expect(consentText()).toMatch(/^Ich biete /);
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
    expect(Array.from(zipBytes(Buffer.from([0, 1, 254, 255]).toString('base64')))).toEqual([0, 1, 254, 255]);
  });

  it('the consent of a contribution is in English the hub’s text of its version, and in German the catalog’s', () => {
    setLanguage('en');
    expect(galleryConsentText()).toBe(GALLERY_CONSENT_TEXT);
    setLanguage('de');
    expect(galleryConsentText()).toMatch(/^Ich gebe /);
    setLanguage('en');
    expect(galleryProposalConsentText()).toBe(GALLERY_PROPOSAL_CONSENT_TEXT);
    setLanguage('de');
    expect(galleryProposalConsentText()).toMatch(/^Ich gebe .*Benutzername/);
    setLanguage('en');
  });

  it('the sentence of the consent for a tile with a project names the project, its package, the number of packages (one or many alike) and the hosts; in English the hub\'s text', () => {
    const project = { name: 'example_sync', package: 'example-sync', version: '1.2.0', packages: [{ name: 'example-sync', version: '1.2.0' }, { name: 'requests', version: '2.32.3' }], hosts: ['api.example.org', '*.cdn.example.org'] };
    setLanguage('en');
    const values: Record<string, string> = { name: 'example_sync', package: 'example-sync', version: '1.2.0', n: '2', hosts: 'api.example.org, *.cdn.example.org' };
    expect(galleryProjectConsentText(project)).toBe(GALLERY_PROJECT_CONSENT_TEXT.replace(/\{(\w+)\}/g, (_, k: string) => values[k]!));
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
    expect(fixRequest('echo')).toBe('Change the gallery copy offers/echo/ so that it can be offered: the offer dialog lists what is wrong with it.');
    expect(libraryStartFromLine('tally')).toContain('widgets/tally/');
    setLanguage('de');
    expect(changeRequest('weather-2')).toBe('Ändere weather-2: ');
  });
});
