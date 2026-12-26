// Two labels' pictures side by side: whoever chooses is not told which is which, and the key knows.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromium } from '@playwright/test';
import { compare, verdicts } from '../lib/compare.mjs';

const VIEWS = ['desktop', 'desktop-opened', 'phone', 'phone-opened', 'opened'];
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let folder;
before(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-compare-')); });
after(() => fs.rmSync(folder, { recursive: true, force: true }));

/** A result file with these runs, each `[task, rep]`, and a picture of every view, which ends with the label's name. */
function results(label, runs) {
  const file = path.join(folder, `${label}.json`);
  fs.mkdirSync(path.join(folder, `${label}-pictures`), { recursive: true });
  const look = (task, rep) => {
    const pictures = VIEWS.map((view) => `${label}-pictures/${task}-${rep}-${view}.png`);
    for (const picture of pictures) fs.writeFileSync(path.join(folder, picture), Buffer.concat([PIXEL, Buffer.from(label)]));
    return { ok: true, pictures };
  };
  return { file, result: { label, results: runs.map(([task, rep, hasTile = true]) => ({ task, rep, job: 'builder', look: hasTile ? look(task, rep) : { ok: false, pictures: [] } })) } };
}
const RUNS = [['countdown-build', 1], ['countdown-build', 2], ['packing-list-build', 1], ['packing-list-build', 2]];
const ASKED = { 'countdown-build': 'Count </script> the days.', 'packing-list-build': 'A packing list.' };

describe('two labels side by side', () => {
  it('pairs the runs of a task, and leaves out a pair of which one has no tile', () => {
    const { key, left } = compare([results('seeing', RUNS), results('blind', [...RUNS.slice(0, 3), ['packing-list-build', 2, false]])], ASKED);
    assert.deepEqual(key.labels, ['seeing', 'blind']);
    assert.deepEqual(key.pairs.map(({ task, rep }) => `${task} ${rep}`).sort(), ['countdown-build 1', 'countdown-build 2', 'packing-list-build 1']);
    assert.equal(left, 1);
  });

  it('refuses the results of one label, and of three', () => {
    const [one, two, three] = ['a', 'b', 'c'].map((label) => results(label, RUNS));
    assert.throws(() => compare([one, one], ASKED), /1 label/);
    assert.throws(() => compare([one, two, three], ASKED), /3 label/);
  });

  it('shows them without a word of the labels, and what was chosen is found with the key', async () => {
    const { page: html, key } = compare([results('seeing', RUNS), results('blind', RUNS)], ASKED);
    assert.doesNotMatch(html, /seeing|blind|-build/);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(html);
      for (const { task, sides } of key.pairs) {
        await page.getByText(`“${ASKED[task]}”`).waitFor();
        const pictures = await page.locator('.sides img').evaluateAll((all) => all.map(({ src }) => atob(src.split(',')[1]).slice(-5)));
        assert.equal(pictures.length, 8);
        assert.ok(pictures.every((end, at) => (end === 'blind') === (sides[at % 2] === 1)), 'a side is of one label');
        await page.getByRole('button', { name: sides[0] === 0 ? 'Left' : 'Right', exact: true }).last().click();
      }
      // The last one is thought over.
      await page.getByRole('button', { name: 'Back to the one before' }).click();
      await page.getByRole('button', { name: 'No difference' }).click();
      const { better, same, open } = verdicts(key, await page.locator('code').innerText());
      assert.deepEqual({ better, same, open }, { better: { seeing: 3, blind: 0 }, same: 1, open: 0 });
    } finally {
      await browser.close();
    }
  });

  it('says how often chance alone gives such a lead', () => {
    const key = { id: '3f9a', labels: ['a', 'b'], pairs: Array.from({ length: 6 }, () => ({ task: 't', rep: 1, sides: [0, 1] })) };
    assert.equal(verdicts(key, '3f9a:LLLLLL').chance, 2 / 64);
    assert.equal(verdicts(key, '3f9a:LLRR=-').chance, 1);
    assert.throws(() => verdicts(key, '3f9b:LLLLLL'), /for the page 3f9b/);
    assert.throws(() => verdicts(key, '3f9a:LL'), /2 choices for 6 pairs/);
  });
});
