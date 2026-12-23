// The template's reference todo widget (workspace-template/examples/todo) in a headless browser, against a
// stand-in for the widget SDK (board.update, board.by, board.byMe and board.fitRows). Two frames on the same data
// are two people with edit rights on one shared list. The stand-in hub refuses a write that was
// based on older data, and the stand-in board.update then calls fn again with the newer data, up to
// 5 times, one change after the other as the SDK keeps their order. Each frame is the opened tile, with its whole list and its field.
// 5 times. Playwright comes from the repository root; without its Chromium these tests are skipped.

import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type FrameLocator, type Page } from '@playwright/test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATE_DIR } from './helpers.ts';

const WIDGET = fs.readFileSync(path.join(TEMPLATE_DIR, 'examples', 'todo', 'index.html'), 'utf8');
const ORIGIN = 'http://board.test';

interface FrameConfig {
  /** The viewer, as the hub would record them in `by`. */
  user: { id: string; name: string };
  readOnly?: boolean;
}

// The hub and the shell in one: holds the data and its version, refuses a write whose base is not
// the current version (409 `changed`, with the current data), and delivers every stored value to
// every frame, the writer's included. `deliverFirst` decides whether frames hear of a write before
// or after the writer gets its answer, since both happen in the real shell. Each step is a task of
// its own that queues the next one, so the order never depends on how long a step takes.
const FAKE_HUB = `
window.fakeHub = {
  data: null, updatedAt: null, by: null, version: 0,
  listeners: [], queue: [], hold: false, deliverFirst: true, failNext: null,
  refused: 0, stored: 0, fnCalls: 0, mutated: 0, setDataCalls: 0,
  clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); },
  snapshot() { return { data: this.clone(this.data), updatedAt: this.updatedAt, by: this.by }; },
  later(fn) { setTimeout(fn, 0); },
  connect(fn) { this.listeners.push(fn); const s = this.snapshot(); this.later(() => fn(s)); },
  write(data, base, user) {
    return new Promise((resolve) => {
      const w = { data, base, user, resolve };
      if (this.hold === true || this.hold === user.id) this.queue.push(w); else this.process(w);
    });
  },
  release() { this.hold = false; this.queue.splice(0).forEach((w) => this.process(w)); },
  process(w) {
    if (this.failNext) { const message = this.failNext; this.failNext = null; this.later(() => w.resolve({ ok: false, code: 'failed', message })); return; }
    if (w.base !== undefined && w.base !== this.updatedAt) {
      this.refused++;
      const s = this.snapshot();
      this.later(() => w.resolve({ ok: false, code: 'changed', ...s }));
      return;
    }
    this.version++; this.stored++;
    this.data = this.clone(w.data); this.updatedAt = 't' + this.version; this.by = w.user;
    const s = this.snapshot();
    const deliver = () => this.listeners.forEach((fn) => fn(this.clone(s)));
    const answer = () => w.resolve({ ok: true, ...s });
    if (this.deliverFirst) this.later(() => { deliver(); this.later(answer); });
    else this.later(() => { answer(); this.later(deliver); });
  },
};`;

/** Inserted before the widget's own script, as the hub inserts the real SDK. */
function sdk(config: FrameConfig): string {
  return `(function (cfg) {
  const hub = parent.fakeHub;
  let data, updatedAt = null, by = null;
  const listeners = [];
  const theme = {};
  const board = {
    get name() { return 'todo'; },
    get data() { return data; },
    get readOnly() { return cfg.readOnly === true; },
    get theme() { return theme; },
    onTheme(fn) { fn(theme); return () => {}; },
    onData(fn) { listeners.push(fn); if (data !== undefined) fn(data); return () => {}; },
    setData(value) {
      if (cfg.readOnly) return Promise.reject(new Error('board.setData: this widget is read-only here'));
      hub.setDataCalls++;
      return hub.write(hub.clone(value), undefined, cfg.user).then((r) => { if (!r.ok) throw new Error(r.message || r.code); });
    },
    // In an opened tile the cover's list is hidden and nothing in it can be measured: the SDK fills in three rows at most.
    fitRows(list, items, row, left) {
      const shown = items.slice(0, 3);
      list.replaceChildren(...shown.map((item, index) => row(item, index)));
      if (left) left(items.length - shown.length);
    },
  };
  // As the SDK does: several changes at once keep their order, and one that fails does not hold up the next.
  let turn = Promise.resolve();
  board.update = (fn) => {
    const done = turn.then(() => store(fn));
    turn = done.catch(() => {});
    return done;
  };
  const store = async (fn) => {
    if (cfg.readOnly) throw new Error('board.update: this widget is read-only here');
    let current = data === undefined ? null : data, base = updatedAt;
    for (let attempt = 0; attempt < 5; attempt++) {
      const arg = hub.clone(current);
      const before = JSON.stringify(arg);
      hub.fnCalls++;
      const next = hub.clone(fn(arg));
      if (JSON.stringify(arg) !== before) hub.mutated++;
      const r = await hub.write(next, base, cfg.user);
      if (r.ok) return hub.clone(r.data);
      if (r.code !== 'changed') throw new Error(r.message || r.code);
      current = r.data; base = r.updatedAt;
    }
    throw new Error('board.update: the data kept changing');
  };
  Object.defineProperty(board, 'by', { get: () => by, enumerable: true });
  Object.defineProperty(board, 'byMe', { get: () => Boolean(by) && by.id === cfg.user.id, enumerable: true });
  Object.defineProperty(window, 'board', { value: Object.freeze(board) });
  // As the tile base does for an opened tile: the view on <html>, and the cover's part hidden.
  document.documentElement.setAttribute('data-view', 'open');
  const style = document.createElement('style');
  style.textContent = ":root[data-view='open'] .t-cover { display: none !important; }";
  document.head.append(style);
  hub.connect((s) => { data = s.data; updatedAt = s.updatedAt; by = s.by; listeners.slice().forEach((fn) => fn(data)); });
})(${JSON.stringify(config)});`;
}

const ANN = { id: 'u_ann', name: 'Ann' };
const BOB = { id: 'u_bob', name: 'Bob' };

let browser: Browser | null = null;
let page: Page | null = null;
let pageErrors: string[] = [];

beforeAll(async () => {
  try {
    browser = await chromium.launch();
  } catch {
    browser = null; // no browser installed for Playwright (npx playwright install chromium)
  }
});
afterAll(async () => {
  await browser?.close();
});
afterEach(async () => {
  const errors = pageErrors;
  await page?.close();
  page = null;
  pageErrors = [];
  expect(errors, 'uncaught errors in the page').toEqual([]);
});

/** A page with one frame per entry, all on the same data. */
async function open(frames: Record<string, FrameConfig>, skip: () => void): Promise<{ hub: (expr: string) => Promise<unknown>; frame: (name: string) => FrameLocator; inFrame: (name: string, expr: string) => Promise<unknown> }> {
  if (!browser) skip();
  page = await browser!.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      const iframes = Object.keys(frames).map((name) => `<iframe name="${name}" src="/w/${name}" width="320" height="440"></iframe>`).join('');
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><script>${FAKE_HUB}</script>${iframes}</body></html>` });
    }
    const config = frames[url.pathname.replace('/w/', '')];
    if (!config) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: 'text/html', body: WIDGET.replace('<script>', () => `<script>${sdk(config)}</script>\n<script>`) });
  });
  await page.goto(`${ORIGIN}/`);
  const p = page;
  const frame = (name: string) => p.frameLocator(`iframe[name="${name}"]`);
  for (const name of Object.keys(frames)) await frame(name).locator('#empty').waitFor();
  const inFrame = (name: string, expr: string) => p.frame({ name })!.evaluate(expr);
  return { hub: (expr: string) => p.evaluate(expr), frame, inFrame };
}

// A state the page reaches within milliseconds; the generous limit is for a machine under load.
const poll = <T>(fn: () => Promise<T> | T) => expect.poll(fn, { timeout: 10_000 });
const texts = (frame: FrameLocator) => frame.locator('#list li .text').allTextContents();
const sorted = async (frame: FrameLocator) => (await texts(frame)).sort();
const byLine = async (frame: FrameLocator) => ((await frame.locator('#by').isVisible()) ? await frame.locator('#by').textContent() : null);

async function addTask(frame: FrameLocator, text: string) {
  await frame.getByRole('textbox', { name: 'New task' }).fill(text);
  await frame.getByRole('textbox', { name: 'New task' }).press('Enter');
}

const storedTexts = (hub: (expr: string) => Promise<unknown>) =>
  hub('(fakeHub.data && fakeHub.data.items || []).map((i) => i.text + (i.done ? " (done)" : "")).sort()') as Promise<string[]>;

describe('the todo widget with board.update', () => {
  for (const deliverFirst of [true, false]) {
    it(`two people adding at the same moment both keep their item (data ${deliverFirst ? 'before' : 'after'} the answer)`, async (ctx) => {
      const { hub, frame } = await open({ ann: { user: ANN }, bob: { user: BOB } }, () => ctx.skip());
      await hub(`fakeHub.deliverFirst = ${deliverFirst}; fakeHub.hold = true`);

      await addTask(frame('ann'), 'Milk');
      await addTask(frame('bob'), 'Bread');
      // Both writes are on their way, each based on the empty list; each frame shows its own item at once.
      await poll(() => hub('fakeHub.queue.length')).toBe(2);
      expect(await texts(frame('ann'))).toEqual(['Milk']);
      expect(await texts(frame('bob'))).toEqual(['Bread']);

      await hub('fakeHub.release()');
      await poll(() => storedTexts(hub)).toEqual(['Bread', 'Milk']);
      await poll(() => sorted(frame('ann'))).toEqual(['Bread', 'Milk']);
      await poll(() => sorted(frame('bob'))).toEqual(['Bread', 'Milk']);
      // The second write was refused once and its fn ran again on the newer data; fn never changed its argument.
      expect(await hub('[fakeHub.stored, fakeHub.refused, fakeHub.fnCalls, fakeHub.mutated, fakeHub.setDataCalls]')).toEqual([2, 1, 3, 0, 0]);
    });
  }

  it('shows someone else\'s change at once, also while an own change is on its way, and says who changed the list', async (ctx) => {
    // ann2 is Ann on another device: it never wrote, so only board.byMe can tell it that Ann's change was hers.
    const { hub, frame, inFrame } = await open({ ann: { user: ANN }, bob: { user: BOB }, ann2: { user: ANN } }, () => ctx.skip());
    await hub('fakeHub.hold = "u_ann"'); // only Ann's writes wait

    await addTask(frame('ann'), 'Milk');
    await poll(() => hub('fakeHub.queue.length')).toBe(1);
    await addTask(frame('bob'), 'Bread');
    await poll(() => storedTexts(hub)).toEqual(['Bread']);
    await poll(() => texts(frame('ann'))).toEqual(['Bread', 'Milk']); // Bob's item, with Ann's own on top
    await poll(() => byLine(frame('ann'))).toBe('Last changed by Bob');
    await poll(() => byLine(frame('ann2'))).toBe('Last changed by Bob');
    await poll(() => inFrame('bob', 'board.by && board.by.name')).toBe('Bob'); // his own change has come back to him
    await poll(() => byLine(frame('bob'))).toBeNull();
    expect(await texts(frame('bob'))).toEqual(['Bread']);

    await hub('fakeHub.release()');
    await poll(() => storedTexts(hub)).toEqual(['Bread', 'Milk']);
    await poll(() => texts(frame('bob'))).toEqual(['Bread', 'Milk']);
    await poll(() => byLine(frame('bob'))).toBe('Last changed by Ann');
    await poll(() => byLine(frame('ann'))).toBeNull();
    await poll(() => inFrame('ann2', 'board.by && board.by.name')).toBe('Ann');
    expect(await byLine(frame('ann2'))).toBeNull();

    // Ticking and removing are changes to one item, by id: both survive when they happen together.
    await hub('fakeHub.hold = true');
    await frame('ann').getByRole('checkbox', { name: 'Milk' }).click();
    await frame('bob').getByRole('button', { name: 'Delete Bread' }).click();
    await poll(() => hub('fakeHub.queue.length')).toBe(2);
    await hub('fakeHub.release()');
    await poll(() => storedTexts(hub)).toEqual(['Milk (done)']);
    for (const name of ['ann', 'bob']) {
      await poll(() => texts(frame(name))).toEqual(['Milk']);
      await poll(() => frame(name).getByRole('checkbox', { name: 'Milk' }).getAttribute('aria-checked')).toBe('true');
    }
    await frame('bob').getByRole('button', { name: 'Clear 1 done' }).click();
    await poll(() => storedTexts(hub)).toEqual([]);
    await poll(() => frame('ann').locator('#empty').isVisible()).toBe(true);
    expect(await hub('fakeHub.mutated')).toBe(0);
  });

  it('sends its own quick changes one after another: each is shown at once and stored in its order at the first try', async (ctx) => {
    const { hub, frame } = await open({ ann: { user: ANN } }, () => ctx.skip());
    await hub('fakeHub.hold = true');

    await addTask(frame('ann'), 'Milk');
    await addTask(frame('ann'), 'Eggs');
    await frame('ann').getByRole('checkbox', { name: 'Milk' }).click();
    // All three show at once; one write is on its way, the other two wait in the frame behind it.
    await poll(() => texts(frame('ann'))).toEqual(['Milk', 'Eggs']);
    expect(await frame('ann').getByRole('checkbox', { name: 'Milk' }).getAttribute('aria-checked')).toBe('true');
    expect(await hub('fakeHub.queue.length')).toBe(1);

    await hub('fakeHub.release()');
    await poll(() => hub('fakeHub.data && fakeHub.data.items.map((i) => i.text + (i.done ? " (done)" : ""))')).toEqual(['Milk (done)', 'Eggs']);
    // None competed with another for the same version, so none was refused and called fn again.
    expect(await hub('[fakeHub.stored, fakeHub.refused, fakeHub.fnCalls, fakeHub.mutated]')).toEqual([3, 0, 3, 0]);
    await poll(() => frame('ann').getByRole('checkbox', { name: 'Milk' }).getAttribute('aria-checked')).toBe('true');
    expect(await texts(frame('ann'))).toEqual(['Milk', 'Eggs']);
  });

  it('a change that fails does not hold up the own change after it', async (ctx) => {
    const { hub, frame } = await open({ ann: { user: ANN } }, () => ctx.skip());
    await hub('fakeHub.hold = true');
    await addTask(frame('ann'), 'Milk');
    await addTask(frame('ann'), 'Eggs');
    await poll(() => hub('fakeHub.queue.length')).toBe(1);
    await hub('fakeHub.failNext = "disk full"; fakeHub.release()');
    await poll(() => frame('ann').locator('#error').textContent()).toBe('Could not save: disk full');
    await poll(() => storedTexts(hub)).toEqual(['Eggs']);
    await poll(() => texts(frame('ann'))).toEqual(['Eggs']);
  });

  it('goes back to what is stored and says so when a change fails', async (ctx) => {
    const { hub, frame } = await open({ ann: { user: ANN } }, () => ctx.skip());
    await addTask(frame('ann'), 'Milk');
    await poll(() => storedTexts(hub)).toEqual(['Milk']);
    await hub('fakeHub.failNext = "disk full"');
    await addTask(frame('ann'), 'Eggs');
    await poll(() => frame('ann').locator('#error').textContent()).toBe('Could not save: disk full');
    await poll(() => texts(frame('ann'))).toEqual(['Milk']);
    expect(await storedTexts(hub)).toEqual(['Milk']);
  });

  it('is read-only for a viewer, who sees the changes and no name', async (ctx) => {
    const { hub, frame } = await open({ ann: { user: ANN }, eve: { user: { id: 'u_eve', name: 'Eve' }, readOnly: true } }, () => ctx.skip());
    await addTask(frame('ann'), 'Milk');
    await poll(() => texts(frame('eve'))).toEqual(['Milk']);
    expect(await frame('eve').getByRole('textbox', { name: 'New task' }).isVisible()).toBe(false);
    expect(await frame('eve').getByRole('checkbox', { name: 'Milk' }).isDisabled()).toBe(true);
    expect(await frame('eve').getByRole('button', { name: 'Delete Milk' }).isVisible()).toBe(false);
    expect(await byLine(frame('eve'))).toBeNull();
    expect(await hub('[fakeHub.stored, fakeHub.refused]')).toEqual([1, 0]);
  });

  it('a fresh list, with nothing ever stored, invites and is not empty; used and emptied, it says is-empty', async (ctx) => {
    const { hub, frame, inFrame } = await open({ ann: { user: ANN } }, () => ctx.skip());
    const empty = () => inFrame('ann', "document.body.classList.contains('is-empty')");
    expect(await hub('fakeHub.data')).toBeNull();
    await poll(() => frame('ann').locator('#empty-title').textContent()).toBe('No tasks yet');
    expect(await empty()).toBe(false);
    await addTask(frame('ann'), 'Milk');
    await poll(() => storedTexts(hub)).toEqual(['Milk']);
    expect(await empty()).toBe(false);
    await frame('ann').getByRole('button', { name: 'Delete Milk' }).click();
    await poll(() => hub('fakeHub.data')).toEqual({ items: [] });
    await poll(() => empty()).toBe(true);
    expect(await frame('ann').locator('#empty-title').textContent()).toBe('Nothing to do');
  });
});
