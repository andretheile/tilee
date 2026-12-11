// gallery/ideas.json: its shape and lengths, at least 24 ideas, the
// ones that need a person's own accounts or data among them, and the German addressing "du".

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { checkIdeas, GalleryError, LANGUAGES, loadIdeas } from '../render.mjs';

const ideas = loadIdeas();

describe('the ideas', () => {
  it('are at least 24, each in both languages with title, text, ask and needs within their lengths', () => {
    assert.ok(ideas.length >= 24, `${ideas.length} ideas`);
    for (const idea of ideas) {
      for (const lang of LANGUAGES) {
        const { title, text, ask, needs } = idea[lang];
        assert.ok(title.length <= 60 && text.length <= 120 && ask.length <= 300, `${idea.id} (${lang}) is too long`);
        assert.ok(needs === null || needs.length <= 120, `${idea.id} (${lang}): needs`);
        assert.ok(/[.!?]$/.test(text), `${idea.id} (${lang}): the sentence ends with a full stop`);
        assert.ok(!title.endsWith('.'), `${idea.id} (${lang}): a title has no full stop`);
      }
    }
  });

  it('include the ones that need a person\'s own accounts or data, which no starter can show', () => {
    const needing = ideas.filter((i) => i.en.needs !== null).map((i) => i.id);
    for (const id of ['parcels', 'mail-tasks', 'running-week', 'portfolio-drift', 'price-rises', 'my-day', 'bins', 'departures', 'pull-requests', 'servers-up']) {
      assert.ok(needing.includes(id), `${id} is there and says what it needs`);
    }
    assert.ok(ideas.length - needing.length >= 8, 'and some that need nothing');
  });

  it('have different titles and asks, and German that says "du" and uses German quotes', () => {
    for (const lang of LANGUAGES) {
      const titles = ideas.map((i) => i[lang].title.toLowerCase());
      assert.equal(new Set(titles).size, titles.length, `${lang}: a title twice`);
    }
    for (const idea of ideas) {
      const de = Object.values(idea.de).filter(Boolean).join(' ');
      assert.doesNotMatch(de, /(?<![.!?:] )\b(Sie|Ihr|Ihre|Ihnen)\b/, `${idea.id}: German addresses the person as "du"`);
      assert.doesNotMatch(de, /"/, `${idea.id}: German quotes are „…“`);
      assert.notEqual(idea.de.ask, idea.en.ask, `${idea.id}: the German ask is written in German`);
    }
  });

  it('come out in one language for the page', () => {
    const de = loadIdeas({ lang: 'de' });
    assert.deepEqual(Object.keys(de[0]).sort(), ['ask', 'id', 'needs', 'text', 'title']);
    assert.equal(de.length, ideas.length);
  });

  it('are refused with a clear message when they break the rules', (t) => {
    const good = { id: 'x', en: { title: 'T', text: 'S.', ask: 'A', needs: null }, de: { title: 'T', text: 'S.', ask: 'A', needs: null } };
    const fault = (ideas, pattern) => assert.throws(() => checkIdeas(ideas), (e) => e instanceof GalleryError && e.code === 'invalid_ideas' && pattern.test(e.message));
    fault([good, good], /twice/);
    fault([{ ...good, en: { ...good.en, title: 'x'.repeat(61) } }], /en\.title must be 1 to 60/);
    fault([{ ...good, de: { ...good.de, ask: 'x'.repeat(301) } }], /de\.ask must be 1 to 300/);
    fault([{ ...good, de: { ...good.de, needs: 'Ein Konto' } }], /set in both languages or in neither/);
    fault([{ ...good, en: { title: 'T', text: 'S.', ask: 'A' } }], /exactly title, text, ask and needs/);
    fault([{ ...good, id: 'Not An Id' }], /"id" must match/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ideas-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'ideas.json'), '[{');
    assert.throws(() => loadIdeas({ file: path.join(dir, 'ideas.json') }), (e) => e.code === 'invalid_json');
  });
});
