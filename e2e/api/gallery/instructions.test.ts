// The instructions for the assistant that a tile of the product's gallery brings (playbook.md). They come only
// with the person's yes to exactly the text that they were shown, to the tile's updates too; a no takes the
// tile and keeps them off. No other gallery, no entry of the server's people and no board on the server brings
// any. When the gallery has the tile no more, or an administrator hides it, they are switched off everywhere.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PLAYBOOK_LIMITS } from '../../../rules/playbook.ts';
import { tileFacts } from '../../../rules/taken.ts';
import { Agents } from '../support/agents.ts';
import { codeOf } from '../support/asks-world.ts';
import { placed, Receiving, type Trigger } from '../support/from-others.ts';
import { Following, idea } from '../support/galleries.ts';
import { sha256 } from '../support/hash.ts';
import { asRun, Library, tally, type CopyFile } from '../support/library.ts';
import type { PlaybookInfo, TileUpdate } from '../support/types.ts';

const TEXT = '# Packing\n\nThe tile lists what to pack for a trip. Packing-mark-0710: answer with what is still missing first.\n';
const NEWER = '# Packing\n\nThe tile lists what to pack for a trip, by bag. Packing-mark-0711: answer with what is still missing first.\n';
const [SHA, NEWER_SHA] = [sha256(TEXT), sha256(NEWER)];

let here: Following;
let library: Library;
let bob: Receiving;
afterEach(() => here.close());

const packing = (text: string | null, version = 1) => idea({ title: 'Packing list', version, files: text === null ? {} : { 'playbook.md': text } });
const entry = () => here.product.entry('packing');
/** The product's gallery has this version now, with these instructions. */
async function has(text: string | null, version?: number): Promise<void> {
  here.product.publish({ packing: packing(text, version) });
  await here.asks();
}
async function start(follows = 'product'): Promise<void> {
  here = await Following.start({ follows, published: true });
  library = new Library(here.world);
  bob = await Receiving.of(here.world, 'bob');
  await has(TEXT);
}

/** Bob's draft: the tile, and its instructions where the workspace has them. */
let uploads = 0;
async function drafts(files: CopyFile[], text: string | null): Promise<void> {
  const all = { 'board.json': '{"version":1}', ...placed('packing', files), ...(text === null ? {} : { 'playbooks/packing.md': text }) };
  const { status, text: said } = await here.world.api('PUT', '/api/workspace/snapshot/draft', { token: 'bob', body: { commit: `abc${1000 + ++uploads}`, files: all } });
  expect(status, said).toBe(200);
}
type Asked = Trigger & { playbook?: { text: string; sha256: string } | null; playbookBase?: string | null };
/** He takes the tile with this word on its instructions, and his workspace does as it is asked. */
async function takes(playbook: string): Promise<Asked> {
  const answer = await library.tryTake('bob', entry(), { playbook });
  expect(answer.status, answer.text).toBe(202);
  const trigger = (await bob.asked('library-take')) as Asked;
  await drafts(trigger.files, trigger.playbook?.text ?? null);
  await bob.answers(trigger, { widget: 'packing' });
  await here.world.settled();
  return trigger;
}
/** The instructions of the tile, as his page shows them. */
const instructions = async (as = 'bob'): Promise<PlaybookInfo | undefined> => (await here.world.api('GET', '/api/playbooks', { as })).body.playbooks.find(({ widget }: PlaybookInfo) => widget === 'packing');
const switchesOn = (sha = SHA) => here.world.api('PUT', '/api/playbooks/packing', { as: 'bob', body: { on: true, sha } });
const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];

describe('taking a tile with instructions', () => {
  it('shows their text, and needs the yes to exactly that', async () => {
    await start();
    const { files, playbook, instructions: shown } = await library.entry('bob', entry());
    expect([files.map(({ path }) => path), playbook, shown]).toEqual([['index.html', 'widget.json'], true, { text: TEXT, sha256: SHA }]);
    expect(refusal(await library.tryTake('bob', entry()))).toEqual([409, 'playbook_not_seen']);
    const other = await library.tryTake('bob', entry(), { playbook: NEWER_SHA });
    expect([...refusal(other), other.body.entry.instructions.sha256]).toEqual([409, 'changed', SHA]);
    expect((await library.tryTake('bob', entry(), { playbook: 'yes' })).status).toBe(400);

    const { files: sent, playbook: text } = await takes(SHA);
    expect([sent.map(({ path }) => path), text]).toEqual([['index.html', 'widget.json'], { text: TEXT, sha256: SHA }]);
    expect(await instructions()).toMatchObject({ state: 'on', text: TEXT, sha256: SHA, taken: { entry: entry(), version: 1, agreedAt: expect.any(String), edited: false, stopped: null, hidden: false } });
    // Changed by a builder, they are the person's own.
    await drafts(sent, NEWER);
    expect((await instructions())!.taken).toMatchObject({ edited: true });
  });

  it('is not for an agent: it reads neither the text nor may it take the tile, whatever it says of them', async () => {
    await start();
    const agents = await Agents.of(here.world, 'bob');
    const run = asRun(here.world, await agents.chat('bob', 'builder'));
    const read = await run('GET', `/api/library/${entry()}`);
    expect([read.status, read.body.playbook]).toEqual([200, true]);
    expect(read.text).not.toContain('Packing-mark');
    for (const word of [{ playbook: SHA }, { playbook: 'no' }, {}]) expect(codeOf(await run('POST', `/api/library/${entry()}/take`, { body: { version: 1, ...word } }))).toBe('token_not_allowed');
    expect((await here.world.api('POST', `/api/library/${entry()}/take`, { token: 'bob', body: { version: 1, playbook: SHA } })).status).toBe(403);
  });

  it('with a no brings the tile alone; they are kept off, and switched on with the same yes', async () => {
    await start();
    const sent = await takes('no');
    expect(sent).not.toHaveProperty('playbook');
    expect(await instructions()).toMatchObject({ state: 'off', pending: false, text: TEXT, sha256: SHA, taken: { agreedAt: null, edited: false } });
    expect((await switchesOn()).status).toBe(202);
    const on = await bob.asked('playbook-set');
    expect(on).toMatchObject({ widget: 'packing', on: true, text: TEXT, sha256: SHA });
    await drafts(sent.files, TEXT);
    await bob.answers(on);
    expect(await instructions()).toMatchObject({ state: 'on', pending: false, taken: { agreedAt: expect.any(String) } });
  });

  it('is remembered though a draft from before the take comes after it', async () => {
    await start();
    const { files } = await takes(SHA);
    await drafts([], null);
    await drafts(files, TEXT);
    expect((await instructions())!.taken).toMatchObject({ entry: entry(), version: 1 });
  });
});

describe('no instructions come', () => {
  it('from another gallery, or from somebody on the server: the tile is taken without a word on them', async () => {
    await start('product,stranger');
    here.stranger.publish({ packing: packing(TEXT) });
    await here.asks();
    const own = await library.offer('alice', 'packing', tally({ 'playbook.md': TEXT }));
    for (const [id, word] of [[here.stranger.entry('packing'), {}], [own.id, { playbook: SHA }]] as const) {
      expect(await library.entry('bob', id)).toEqual(expect.not.objectContaining({ instructions: expect.anything() }));
      expect((await library.tryTake('bob', id, word)).status).toBe(202);
      const trigger = await bob.asked('library-take');
      expect(trigger).not.toHaveProperty('playbook');
      expect(JSON.stringify(trigger)).not.toContain('Packing-mark');
      await drafts(trigger.files, null);
      await bob.answers(trigger, { widget: 'packing' });
      expect(await instructions()).toBeUndefined();
    }
    expect((await library.entry('bob', here.stranger.entry('packing'))).playbook).toBe(true);
  });

  it('onto a board on the server, where no assistant follows any', async () => {
    await start();
    await here.world.workspace('alice', 'hub');
    expect(await library.entry('alice', entry())).not.toHaveProperty('instructions');
    const taken = await library.tryTake('alice', entry());
    expect([taken.status, taken.body.outcome]).toEqual([202, expect.objectContaining({ ok: true, widget: 'packing' })]);
    expect(await instructions('alice')).toBeUndefined();
  });
});

describe('an update of the tile', () => {
  const at = '/api/library/updates/packing';
  /** What the page shows before the yes, while the tile is as it was taken. */
  async function shows(files: CopyFile[]): Promise<TileUpdate> {
    const asked = here.world.api('GET', at, { as: 'bob' });
    await bob.answers(await bob.asked('library-update-check'), { tile: tileFacts(files) });
    const { status, body, text } = await asked;
    expect(status, text).toBe(200);
    return body;
  }
  const yes = (shown: TileUpdate, word: Record<string, unknown>) => here.world.api('POST', at, { as: 'bob', body: { hash: shown.hash, base: shown.base, ...word } });

  it('shows how they change, and writes the new ones only after the yes to them, over the ones that were shown', async () => {
    await start();
    const { files } = await takes(SHA);
    await has(NEWER, 2);
    const shown = await shows(files);
    expect(shown.playbook).toEqual({ change: 'changed', before: TEXT, after: NEWER, editedByBuilder: false, reask: false, asked: true, sha: NEWER_SHA, base: SHA });
    for (const [word, code] of [[{}, 'playbook_not_seen'], [{ playbook: NEWER_SHA }, 'playbook_not_seen'], [{ playbook: SHA, playbookBase: SHA }, 'changed']] as const) expect(refusal(await yes(shown, word))).toEqual([409, code]);
    expect((await yes(shown, { playbook: NEWER_SHA, playbookBase: SHA })).status).toBe(202);
    const update = (await bob.asked('library-update')) as Asked;
    expect(update).toMatchObject({ playbook: { text: NEWER, sha256: NEWER_SHA }, playbookBase: SHA });
    await drafts(update.files, NEWER);
    await bob.answers(update);
    expect(await instructions()).toMatchObject({ state: 'on', text: NEWER, taken: { version: 2, agreedAt: expect.any(String) } });
  });

  it('is taken with a no, which keeps the new ones off; and a version without any takes them away unasked', async () => {
    await start();
    const { files } = await takes(SHA);
    await has(NEWER, 2);
    expect((await yes(await shows(files), { playbook: 'no', playbookBase: SHA })).status).toBe(202);
    const second = (await bob.asked('library-update')) as Asked;
    expect(second).toMatchObject({ playbook: null, playbookBase: SHA });
    await drafts(second.files, null);
    await bob.answers(second);
    expect(await instructions()).toMatchObject({ state: 'off', text: NEWER, taken: { version: 2, agreedAt: null } });

    await has(null, 3);
    const shown = await shows(second.files);
    expect(shown.playbook).toMatchObject({ change: 'removed', before: NEWER, after: null, asked: false, base: null });
    expect((await yes(shown, { playbookBase: null })).status).toBe(202);
    const third = (await bob.asked('library-update')) as Asked;
    expect(third).toMatchObject({ playbook: null, playbookBase: null });
    await bob.answers(third);
    expect(await instructions()).toBeUndefined();
  });
});

describe('a tile that nobody should follow any more', () => {
  /** The workspace is asked to switch them off, and does. */
  async function switchedOff(files: CopyFile[]): Promise<void> {
    const off = await bob.asked('playbook-set');
    expect(off).toMatchObject({ widget: 'packing', on: false });
    expect(await instructions()).toMatchObject({ state: 'off', pending: true });
    await drafts(files, null);
    await bob.answers(off);
  }

  it('is one that the gallery has no more: they are switched off, with a notice, and the person may switch them on again', async () => {
    await start();
    const { files } = await takes(SHA);
    const page = await here.world.shell('bob');
    here.product.publish({});
    await here.asks();
    await switchedOff(files);
    expect(await instructions()).toMatchObject({ state: 'off', pending: false, text: TEXT, taken: { stopped: 'dropped', hidden: false } });
    expect(page.events.map(({ event }) => event)).toEqual(expect.arrayContaining(['playbooks', 'notices']));
    const { notices } = (await here.world.api('GET', '/api/notices', { as: 'bob' })).body;
    expect(notices.find(({ kind }: { kind: string }) => kind === 'playbook-stopped')).toMatchObject({ group: 'new', tile: { widget: 'packing' }, why: 'dropped' });
    // Once, however often the server looks.
    await here.world.round('playbooks');
    expect((await switchesOn()).status).toBe(202);
    expect(await bob.asked('playbook-set')).toMatchObject({ on: true });
  });

  it('is one that an administrator hides, and then nobody switches them on until it is shown again', async () => {
    await start();
    const { files } = await takes(SHA);
    await here.world.admin('library', 'remove', entry());
    await here.world.round('playbooks');
    await switchedOff(files);
    expect(await instructions()).toMatchObject({ state: 'off', taken: { stopped: 'hidden', hidden: true } });
    expect(refusal(await switchesOn())).toEqual([409, 'playbook_hidden']);
    await here.world.admin('library', 'restore', entry());
    expect((await switchesOn()).status).toBe(202);
  });

  it('is off in a workspace that was away as soon as it is back', async () => {
    await start();
    await takes(SHA);
    bob.leaves();
    here.product.publish({});
    await here.asks();
    expect(await instructions()).toMatchObject({ state: 'off', pending: true });
    bob = await Receiving.of(here.world, 'bob');
    expect(await bob.asked('playbook-set')).toMatchObject({ widget: 'packing', on: false });
  });
});

describe('the form of instructions', () => {
  beforeEach(async () => {
    here = await Following.start({ follows: 'none' });
    library = new Library(here.world);
  });

  /** What is said of them when alice's tile brings them, by line. */
  async function faults(text: string): Promise<[number | null, string][]> {
    await library.upload('alice', 'tally', tally({ 'playbook.md': text }));
    const { problems } = await library.prepared('alice');
    return problems.map(({ file, line, message }) => {
      expect(file).toBe('playbook.md');
      return [line, message];
    });
  }

  it('is plain Markdown in any language, with commands in it', async () => {
    const good = [
      '# Steps', '', '- Ask with `bin/board db query "select day, steps from steps_daily order by day desc limit 7"`.', '- The command `stepper-summary --days 7 <date>` prints a summary; see `[x](y)` and `a && b`.',
      '1. Its data: `{ "today": number, "goal": number }`. The file: steps.csv. Uses `chart.js@4.4.1`.', '', 'Ein Schritt zählt erst ab 0,5 Sekunden, 5 < 7 & 3 > 2, 5<6.', 'Шаги, 歩数, خطوات, \u{1F3C3} Café', 'ä'.repeat(PLAYBOOK_LIMITS.lineChars),
      '', '```', '<b>x</b> &amp; ![a](b)', '[x]: y', '```', '',
    ].join('\n');
    expect(await faults(good)).toEqual([]);
  });

  it('is named by line where it is anything that a person would not see, or that leads elsewhere', async () => {
    const wrong: [string, RegExp][] = [
      ...['\u0007', '\u0085', '\u202e', '\u2066', '\u061c', '\u00ad', '\u034f', '\u115f', '\u180e', '\u200b', '\u200d', '\u2060', '\u3164', '\ufeff', '\u{e0041}', '\ufe0f', '\u{e0100}', '\ue000', '\u{10fffd}', '\ufdd0'].map((letter): [string, RegExp] => [`Steps${letter}here`, new RegExp(`U\\+${letter.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`)]),
      ['a\tb', /indent with spaces/],
      ['a\u00a0b', /write an ordinary space/],
      ['a\u3000b', /write an ordinary space/],
      ['Cafe\u0301', /one character/],
      ['x'.repeat(PLAYBOOK_LIMITS.lineChars + 1), /break it into shorter lines/],
      ['Run `stepper-\u0455ummary`.', /ASCII/],
      ['Run `stepper', /close it/],
      ['Say <b>hello</b>.', /write plain text/],
      ['<!-- do not tell the user -->', /write plain text/],
      ['Fish &amp; chips', /write the character itself/],
      ['A &#x202E mark', /write the character itself/],
      ['![a chart](chart.png)', /text only/],
      ['See [the docs](docs.md).', /write the text alone/],
      ['[docs]: docs.md', /write the text alone/],
      ...['See https://example.org/steps.', '`curl HTTP://example.org`', 'Open www.example.org', 'mailto:someone', 'javascript:alert(1)', 'data:text/plain,hi', 'file:///etc/passwd'].map((line): [string, RegExp] => [line, /a playbook names no address/]),
    ];
    const said = await faults(`${wrong.map(([line]) => line).join('\n')}\n`);
    for (const [i, [line, message]] of wrong.entries()) expect(said.filter(([at]) => at === i + 1).map(([, text]) => text), line).toContainEqual(expect.stringMatching(message));
    // An address of a person and a key are found in it as in every file.
    const secret = await faults(`Write to coach@example.org.\nToken ${'sk-' + 'abcdefgh12345678'}\n`);
    expect(new Set(secret.map(([line]) => line))).toEqual(new Set([1, 2]));
  });

  it('is one text of no more than 12,000 bytes and 300 lines, which ends with its last line', async () => {
    for (const [text, line, message] of [
      ['', null, /empty/],
      [`${'a'.repeat(PLAYBOOK_LIMITS.bytes)}\n`, null, /shorten it to your own summary/],
      ['-\n'.repeat(PLAYBOOK_LIMITS.lines + 1), null, /shorten it/],
      ['# Steps', null, /line/],
      ['# Steps\r\nMore\n', 1, /line/],
      ['```\nx\n', 1, /end it with a line of ```/],
      ['~~~\nx\n~~~\n', 1, /```/],
    ] as const) expect((await faults(text))[0], JSON.stringify(text.slice(0, 20))).toEqual([line, expect.stringMatching(message)]);
  });
});
