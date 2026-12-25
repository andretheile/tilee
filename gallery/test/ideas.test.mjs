// gallery/ideas.json: its shape and lengths, at least 24 ideas, the
// ones that need a person's own accounts or data among them, and the German addressing "du".

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const LANGUAGES = ['en', 'de'];
const ideas = JSON.parse(readFileSync(new URL('../ideas.json', import.meta.url), 'utf8'));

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
});
