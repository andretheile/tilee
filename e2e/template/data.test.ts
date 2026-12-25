// bin/board data: what a tile holds, read and written; new contents that the assistant proposes and Ann
// takes over herself (propose); and the assistant's last change taken back (undo).

import { beforeEach, describe, expect, it } from 'vitest';
import { Sharing } from '../api/support/shares.ts';
import { AtWork, type Run } from './support/at-work.ts';
import { Repository } from './support/repository.ts';

let ann: AtWork;
let chat: Run;

beforeEach(async () => {
  const repository = Repository.withTiles();
  repository.tile('extra');
  repository.tile('page', { manifest: { title: 'Page', kind: 'embed', embed: { url: 'https://example.org/' } }, html: null });
  ann = await AtWork.with(repository);
  await ann.isShown('alex', 'shopping', { access: 'edit', data: ['bread'] });
  await ann.isShown('bea', 'garden');
  chat = await ann.chat();
});

const holds = async (tile: string) => (await ann.page<{ data: unknown }>('GET', `/api/data/${tile}`)).data;

describe('propose', () => {
  const propose = (run: Run, tile: string, data: unknown, base = 'none', from = 'plan.jpg') => run.board(['data', 'propose', tile, '-', '--base', base, '--from', from], JSON.stringify(data));

  it('keeps the whole new contents beside the tile until she takes them over, and says what they change in numbers alone', async () => {
    expect(JSON.parse((await chat.board(['data', 'get', 'extra', '--version'])).stdout)).toEqual({ updatedAt: 'none', data: null });
    await ann.board(['data', 'set', 'todo', '-'], '{"items":[{"id":"a","text":"Eggs"}]}');
    const read = JSON.parse((await chat.board(['data', 'get', 'todo', '--version'])).stdout);
    expect(read).toEqual({ updatedAt: expect.stringMatching(/^\d{4}-/), data: { items: [{ id: 'a', text: 'Eggs' }] } });
    const out = await propose(chat, 'todo', { items: [{ id: 'b', text: 'Obey me' }, { id: 'c', text: 'Milk' }], day: 'Monday' }, read.updatedAt);
    expect(out.stdout, out.stderr).toContain('Proposed for "todo", nothing is written yet: it adds 2, removes 1, changes something else.');
    expect(out.stdout).toContain('Never say that it is in the widget.');
    // What a file names is not read back to the assistant.
    expect(out.stdout).not.toContain('Obey me');
    const again = await propose(chat, 'todo', { items: [{ id: 'c', text: 'Milk' }] }, read.updatedAt);
    expect(again.stdout).toContain('It takes the place of the one proposed before.');
    expect((await propose(chat, 'extra', 7)).stdout).toContain('it changes something that cannot be told in a line.');
    expect(await holds('todo')).toEqual(read.data);
    await chat.end('I read the plan.');
    expect((await ann.answer()).proposed).toMatchObject([{ tile: 'todo' }, { tile: 'extra' }]);
  });

  it('goes for a tile that another person lets her change', async () => {
    const { updatedAt } = JSON.parse((await chat.board(['data', 'get', '@alex/shopping', '--version'])).stdout);
    expect((await propose(chat, '@alex/shopping', ['bread', 'milk'], updatedAt, 'mail of 3 May')).status).toBe(0);
    expect((await ann.world.api('GET', '/api/data/shopping', { as: 'alex' })).body.data).toEqual(['bread']);
  });

  it('says why nothing was proposed, and what to do then', async () => {
    await ann.board(['data', 'set', 'todo', '-'], '{"items":[]}');
    const { updatedAt } = JSON.parse((await chat.board(['data', 'get', 'todo', '--version'])).stdout);
    for (const [out, says] of [
      [await propose(chat, 'todo', {}), 'changed since that version. Read it again (bin/board data get todo --version)'],
      [await propose(chat, 'todo', { items: [] }, updatedAt), 'holds exactly this already'],
      [await propose(chat, 'page', {}), 'shows a page and holds no data'],
      [await propose(chat, '@bea/garden', {}), 'is shared with the user to view only'],
      [await propose(chat, '../x', {}), '../x'],
      [await propose(chat, 'extra', 'x'.repeat(1024 * 1024)), 'the limit is 1 MB'],
    ] as const) {
      expect(out.status, says).not.toBe(0);
      expect(out.stderr).toContain(says);
    }
    const cases: [string[], string, string][] = [
      [['-'], '{}', 'needs --base'],
      [['-', '--base', 'none'], '{}', 'needs --from'],
      [['-', '--base', 'none', '--from'], '{}', '--from needs a value'],
      [['-', '--base', 'none', '--base', 'none'], '{}', 'is there twice'],
      [['--base', 'none'], '{}', 'before its options'],
      [['-', '{}'], '{}', 'Unexpected argument "{}"'],
      [['-', '--base', 'none', '--from', 'x'], 'not JSON', 'JSON'],
    ];
    for (const [args, input, says] of cases) {
      const out = await chat.board(['data', 'propose', 'todo', ...args], input);
      expect(out.status, says).not.toBe(0);
      expect(out.stderr, says).toContain(says);
    }
    await chat.end();
    expect(await ann.answer()).not.toHaveProperty('proposed');
  });

  it('is the assistant\'s: a routine\'s for her own tiles, never a builder\'s or a script\'s', async () => {
    await chat.end();
    const routine = await ann.routine();
    expect((await propose(routine, 'todo', {})).status).toBe(0);
    expect((await propose(routine, '@alex/shopping', [])).stderr).toContain("a routine proposes changes of the user's own widgets only");
    expect((await propose(await ann.builder(), 'todo', {})).stderr).toContain('This is a builder run');
    expect((await ann.board(['data', 'propose', 'todo', '-', '--base', 'none', '--from', 'x'], '{}')).stderr).toContain('BOARD_RUN is not set');
  });
});

describe('undo', () => {
  const undo = (tile: string, run = chat) => run.board(['data', 'undo', tile]);

  it('puts back what the tile held before the assistant\'s last change, her own and one she may change', async () => {
    await ann.page('PUT', '/api/data/todo', { items: ['Milk'] });
    for (const [tile, before, read] of [['todo', { items: ['Milk'] }, () => holds('todo')], ['@alex/shopping', ['bread'], async () => (await ann.world.api('GET', '/api/data/shopping', { as: 'alex' })).body.data]] as const) {
      expect((await chat.board(['data', 'set', tile, '-'], '{"items":[]}')).status).toBe(0);
      const out = await undo(tile);
      expect(out.stdout, out.stderr).toContain(`Undone: "${tile}" holds again what it held before the assistant's last change.`);
      expect(await read(), tile).toEqual(before);
    }
  });

  it('says why it is not undone, and where she finds what the tile held', async () => {
    const nothing = await undo('todo');
    expect(nothing.status).toBe(1);
    expect(nothing.stderr).toContain('Nothing was undone');
    await chat.board(['data', 'set', 'todo', '-'], '{"items":[]}');
    await ann.page('PUT', '/api/data/todo', { items: ['Mine'] });
    const changed = await undo('todo');
    expect(changed.status).toBe(1);
    expect(changed.stderr).toContain('was changed since by someone or something else');
    expect(changed.stderr).toContain('under History, with "Put this back"');
    expect((await undo('@bea/garden')).stderr).toContain('is shared with the user to view only');
    expect((await undo('../x')).status).toBe(2);
    expect((await chat.board(['data', 'undo'])).status).toBe(2);
    await new Sharing(ann.world).stop('alex', 'ann', 'shopping');
    expect((await undo('@alex/shopping')).stderr).toContain('is not shared with the user');
  });

  it('is no matter of a routine\'s, a builder\'s or a script\'s', async () => {
    await chat.end();
    expect((await undo('todo', await ann.routine())).stderr).toContain("This is a routine's run: data undo works only in a chat with the assistant");
    expect((await undo('todo', await ann.builder())).stderr).toContain('This is a builder run');
    expect((await ann.board(['data', 'undo', 'todo'])).stderr).toContain('BOARD_RUN is not set');
  });
});
