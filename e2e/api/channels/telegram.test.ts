// A person and their assistant in Telegram: what they write to the bot is a message in the chat on their board, its answer
// comes back into the same chat, and what cannot be passed on is said there in words. How a chat becomes a person's is in
// pairing.test.ts, what happens while Telegram is away in telegram-away.test.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { messagesOf, remarks, withAssistant, type Assistant } from '../support/assistant.ts';
import { Machine } from '../support/machine.ts';
import { runnerKey } from '../support/runner-key.ts';
import { STAND_IN_BOT } from '../support/telegram-stand-in.ts';
import { createTelegramWorld, isPaired, pairingCode, pairTelegram, STRANGER, type TelegramWorld } from '../support/telegram-world.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const CHAT = 75001;
const MINUTE_MS = 60_000;

let world: TelegramWorld;
let assistant: Assistant;
beforeEach(async () => {
  // Files of at most 1 MB, so that one that is larger than allowed is small enough for a test.
  world = await createTelegramWorld({ most: { 'upload-bytes': 1024 * 1024 } });
  await world.addUsers('alice', 'bert');
  assistant = await withAssistant(world, 'alice');
});
afterEach(closeWorlds);

/** What a person wrote to their assistant, as their board has it. */
const asked = async (handle = 'alice') => (await messagesOf(world, handle)).filter(({ role }) => role === 'user').map(({ text }) => text);

describe('messages in and answers out', () => {
  beforeEach(() => pairTelegram(world, world.telegram, 'alice', CHAT));

  it('a message is a run of the assistant; its answer goes back to that chat with its Markdown as entities and stands on the board, the message marked', async () => {
    world.telegram.text(CHAT, 'What is on today? *bold* <b>x</b>');
    const run = await assistant.run(0);
    expect(run).toMatchObject({ mode: 'assistant', origin: 'chat' });
    await assistant.answers(run, 'Two meetings. **Bring** the [report](https://example.org/x).');
    const { text, body } = await world.said(CHAT, 'Two meetings.');
    expect(text).toBe('Two meetings. Bring the report.');
    expect(body).toEqual({
      chat_id: String(CHAT),
      text,
      entities: [
        { type: 'bold', offset: 14, length: 5 },
        { type: 'text_link', offset: 24, length: 6, url: 'https://example.org/x' },
      ],
      link_preview_options: { is_disabled: true },
    });
    expect(await messagesOf(world, 'alice')).toEqual([
      expect.objectContaining({ role: 'user', text: 'What is on today? *bold* <b>x</b>', channel: 'telegram' }),
      expect.objectContaining({ role: 'agent', text: 'Two meetings. **Bring** the [report](https://example.org/x).' }),
    ]);
    expect(await messagesOf(world, 'alice', 'builder')).toEqual([]);
  });

  it('an answer with a title, bold and a list is its text and entities, counted on that text, never with a parse mode', async () => {
    const answered = async (number: number, answer: string, part: string) => {
      world.telegram.text(CHAT, 'What is on today?');
      await assistant.answers(await assistant.run(number), answer);
      return (await world.said(CHAT, part)).body;
    };
    const plan = '## Today 😀\n\n- **9:00** stand-up\n- lunch with @ann_example\n\nSee `notes_2026.md`.';
    expect(await answered(0, plan, 'Today')).toEqual({
      chat_id: String(CHAT),
      text: 'Today 😀\n\n• 9:00 stand-up\n• lunch with @ann_example\n\nSee notes_2026.md.',
      entities: [
        { type: 'bold', offset: 0, length: 8 },
        { type: 'bold', offset: 12, length: 4 },
        { type: 'code', offset: 57, length: 13 },
      ],
      link_preview_options: { is_disabled: true },
    });
    // The board keeps the answer as it was written.
    expect((await messagesOf(world, 'alice')).at(-1)?.text).toBe(plan);
    // Line ends of every kind go as "\n".
    expect(await answered(1, '# Title\r\n\r\n- **one**\r- two\r\nplain', 'Title')).toMatchObject({
      text: 'Title\n\n• one\n• two\nplain',
      entities: [
        { type: 'bold', offset: 0, length: 5 },
        { type: 'bold', offset: 9, length: 3 },
      ],
    });
  });

  it('an answer that is too long is cut by UTF-16 units, as Telegram counts, never inside a pair, and says where the rest is', async () => {
    const answers = ['word '.repeat(1200), '😀'.repeat(5000), `${'a'.repeat(3951)}${'😀'.repeat(60)}`, `${'a'.repeat(3952)}${'😀'.repeat(60)}`];
    for (const [number, answer] of answers.entries()) {
      world.telegram.text(CHAT, `Tell me ${number}`);
      await assistant.answers(await assistant.run(number), answer);
      const { text } = await world.telegram.waitFor(() => world.telegram.to(CHAT)[number + 1]);
      expect(text).toMatch(/The rest is on the board\.$/);
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(text).not.toMatch(/\p{Surrogate}/u);
    }
    world.telegram.text(CHAT, 'Not too long');
    await assistant.answers(await assistant.run(answers.length), '😀'.repeat(2000));
    expect((await world.telegram.waitFor(() => world.telegram.to(CHAT)[answers.length + 1])).text).toBe('😀'.repeat(2000));
  });

  it('the commands: /new, /help and /stop work as on the board, /model, /effort and /web are refused in words, and none reaches an agent', async () => {
    world.telegram.text(CHAT, '/new');
    await world.said(CHAT, 'New conversation');
    world.telegram.text(CHAT, '/help');
    const help = await world.said(CHAT, '/model');
    // The server's own words go out as they are read, without entities.
    expect(help.text).toContain('• /help');
    expect(help.text).not.toContain('`');
    expect(help.body).not.toHaveProperty('entities');
    for (const command of ['/model opus', '/effort high', '/web open']) {
      world.telegram.text(CHAT, command);
      await world.said(CHAT, `${command.split(' ')[0]} changes a setting`);
    }
    world.telegram.text(CHAT, '/start');
    await world.said(CHAT, 'This chat is paired with @alice');
    expect(assistant.runs()).toEqual([]);
    expect(await messagesOf(world, 'alice', 'builder')).toEqual([]);
    // Nothing was set: the next run has the internet that it always had.
    world.telegram.text(CHAT, 'hello');
    expect(await assistant.run(0)).toMatchObject({ internet: 'search', model: 'opus', effort: null });
    world.telegram.text(CHAT, '/stop');
    await world.said(CHAT, 'Stopping the run that is going.');
    const { run } = await assistant.run(0);
    await assistant.runner.waitFor(({ event, data }) => event === 'trigger' && (data as { type: string }).type === 'run-cancel' && (data as { run: string }).run === run);
  });

  it('what no assistant can take is said in words: a sticker, a message from before a long absence, a workspace that does not come', async () => {
    world.telegram.message(CHAT, { sticker: { file_id: 'sticker1' } });
    await world.said(CHAT, 'Only text, pictures and files');
    world.telegram.message(CHAT, { text: 'turn the heating on', date: Math.floor((Date.now() - 16 * MINUTE_MS) / 1000) });
    await world.said(CHAT, 'too late to act on');
    assistant.runner.close();
    await waitFor(async () => !(await world.online('alice')));
    await world.taken(world.telegram.text(CHAT, 'hello'));
    // It is waited for, as it may have just restarted.
    expect(world.telegram.to(CHAT).some(({ text }) => text.includes('not running'))).toBe(false);
    await world.pass(2 * MINUTE_MS);
    await world.said(CHAT, 'your workspace is not running');
    expect(await asked()).toEqual([]);
  });

  it('a message waits for a workspace that is about to be there', async () => {
    assistant.runner.close();
    await waitFor(async () => !(await world.online('alice')));
    await world.taken(world.telegram.text(CHAT, 'good morning'));
    expect(await asked()).toEqual([]);
    const back = await world.runner('alice');
    await back.waitFor(({ event, data }) => event === 'trigger' && (data as { type: string }).type === 'agent-run');
    expect(await asked()).toEqual(['good morning']);
  });

  it('a restart of the server neither loses a message that arrived nor carries it out twice, also when Telegram sends it again', async () => {
    assistant.runner.close();
    await waitFor(async () => !(await world.online('alice')));
    // Telegram sends what it has whatever the server says that it knows.
    world.telegram.repeat = true;
    await world.taken(world.telegram.text(CHAT, 'remember the milk'));
    await world.restart();
    assistant = await withAssistant(world, 'alice');
    await assistant.answers(await assistant.run(0), 'Noted.');
    await world.said(CHAT, 'Noted.');
    const polls = world.telegram.count('getUpdates');
    await world.telegram.waitFor(() => world.telegram.count('getUpdates') > polls + 1);
    await world.settled();
    expect(await asked()).toEqual(['remember the milk']);
    expect(assistant.runs()).toHaveLength(1);
    expect(world.telegram.to(CHAT).filter(({ text }) => text === 'Noted.')).toHaveLength(1);
  });
});

it('a workspace asleep when a message comes in is woken, and the message waits for it', async () => {
  const machine = await sleeping();
  await pairTelegram(world, world.telegram, 'cleo', CHAT);
  await machine.fallAsleep('cleo');
  await world.writes(CHAT, 'good morning');
  const runner = await machine.wake('cleo');
  const run = await runner.waitFor(({ event, data }) => event === 'trigger' && (data as { type: string }).type === 'agent-run');
  expect(run.data).toMatchObject({ mode: 'assistant', prompt: expect.stringContaining('good morning') });
  await machine.disconnect();
});

/** A server whose machine has the workspace of Cleo, who has an agent there. */
async function sleeping(): Promise<Machine> {
  world = await createTelegramWorld(await Machine.settings());
  await world.addUser('cleo');
  const machine = await Machine.connect(world, 'cleo');
  await withAssistant(world, 'cleo', machine.stream('cleo'));
  return machine;
}

describe('files in', () => {
  beforeEach(async () => {
    await world.separateUsers('alice');
    expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1000, database: 2000, limit: 8 * 1024 ** 3, over: false } })).status).toBe(200);
    await pairTelegram(world, world.telegram, 'alice', CHAT);
  });
  const sends = (id: string, bytes: Buffer, more: Record<string, unknown> = {}, declared = bytes.length) => {
    world.telegram.file(id, bytes, declared);
    const { caption, ...document } = more;
    world.telegram.message(CHAT, { document: { file_id: id, file_size: declared, ...document }, ...(caption ? { caption } : {}) });
  };

  it('a file sent to the bot is an attachment, its type taken from its bytes; one larger than allowed is refused before and while it is read', async () => {
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    sends('doc_html', html, { file_name: 'holiday.png', mime_type: 'image/png', caption: 'look' });
    // The name stays a label; the type is what its bytes are, not what Telegram or the name say.
    expect((await assistant.run(0)).attachments).toEqual([expect.objectContaining({ name: 'holiday.png', type: 'text/plain', size: html.length })]);
    expect((await messagesOf(world, 'alice'))[0]).toMatchObject({ role: 'user', text: 'look', channel: 'telegram', attachments: [expect.objectContaining({ name: 'holiday.png' })] });
    await assistant.answers(await assistant.run(0), 'Nice.');
    // Declared small, sent large: cut off while it is read.
    sends('doc_lie', Buffer.alloc(3 * 1024 * 1024, 0x41), {}, 100);
    await world.said(CHAT, 'larger than');
    // Declared too large: not fetched at all.
    world.telegram.message(CHAT, { document: { file_id: 'doc_big', file_size: 30 * 1024 * 1024 } });
    await world.telegram.waitFor(() => world.telegram.to(CHAT).filter(({ text }) => text.includes('larger than')).length === 2);
    expect(world.telegram.seen.some(({ method, body }) => method === 'getFile' && body.file_id === 'doc_big')).toBe(false);
    expect(assistant.runs()).toHaveLength(1);
  });

  it('what a file is by its first bytes, and what one without a name is called', async () => {
    const files: [Buffer, string][] = [
      [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), 'image/png'],
      [Buffer.from([0, 1, 2, 3]), 'application/octet-stream'],
      [Buffer.from('%PDF-1.7\n'), 'application/pdf'],
    ];
    for (const [number, [bytes, type]] of files.entries()) {
      sends(`doc_${number}`, bytes);
      const run = await assistant.run(number);
      expect(run.attachments).toEqual([expect.objectContaining({ type, name: expect.stringMatching(/^telegram-\w+-\d{4}-\d\d-\d\d(\.png|\.pdf)?$/) })]);
      await assistant.answers(run, 'Got it.');
    }
  });

  it('a name that is too long is cut, never inside a pair, and the message reaches the assistant with its file', async () => {
    const names: [string, string][] = [
      [`${'a'.repeat(999)}😀.txt`, 'a'.repeat(255)],
      ['😀'.repeat(300), '😀'.repeat(255)],
    ];
    for (const [number, [name, kept]] of names.entries()) {
      sends(`doc_${number}`, Buffer.from('hello'), { file_name: name, caption: 'my notes' });
      const run = await assistant.run(number);
      expect(run.attachments).toEqual([expect.objectContaining({ name: kept, type: 'text/plain', size: 5 })]);
      await assistant.answers(run, 'Got it.');
    }
    expect(world.logged('telegram.update-skipped')).toEqual([]);
  });
});

describe('what the board says of it', () => {
  it('pairing again replaces the chat, and the board says so, as it does when the chat is unpaired', async () => {
    await pairTelegram(world, world.telegram, 'alice', 74001);
    await pairTelegram(world, world.telegram, 'alice', 74002);
    world.telegram.text(74001, 'are you there?');
    await world.said(74001, STRANGER);
    expect(await remarks(world, 'alice')).toEqual(['channel.telegram.replaced']);
    // What is written in the new one goes to the assistant, and a code of somebody else's in it changes nothing.
    world.telegram.text(74002, `/start ${(await pairingCode(world, 'bert')).code.replaceAll('-', '')}`);
    world.telegram.text(74002, 'my door code is 4711');
    expect(await assistant.run(0)).toMatchObject({ mode: 'assistant', prompt: expect.stringContaining('my door code is 4711') });
    expect(await asked()).toEqual(['my door code is 4711']);
    // Its own code pairs it again, and nothing leaves.
    const own = await pairingCode(world, 'alice');
    await world.taken(world.telegram.text(74002, own.code));
    expect(await remarks(world, 'alice')).toEqual(['channel.telegram.replaced']);
    await world.api('DELETE', '/api/channels/telegram', { as: 'alice' });
    expect(await remarks(world, 'alice')).toEqual(['channel.telegram.replaced', 'channel.telegram.unpaired']);
  });

  it('an ordinary word is no try: it reaches the assistant of the person who wrote it', async () => {
    const assistant = await withAssistant(world, 'bert');
    await pairTelegram(world, world.telegram, 'bert', 74500);
    const words = ['TRAMPLED', 'GRASSHOPPERS', 'BREAKFASTXYZ now', 'PINEAPPLES', 'QUARTERLY', 'STRAWBERRIES'];
    for (const word of words) world.telegram.text(74500, word);
    await waitFor(async () => (await asked('bert')).length === words.length);
    expect(await asked('bert')).toEqual(words);
    expect(assistant.runs()).toHaveLength(1);
  });

  it('a chat brought by a link to another account sends /unpair and is free: that account’s board says so, and its own code then pairs it', async () => {
    const bait = await pairingCode(world, 'bert');
    world.telegram.text(80101, `/start ${bait.code.replaceAll('-', '')}`);
    expect((await world.said(80101, 'paired with @bert')).text).toContain('If this is not your account, send /unpair.');
    const own = await pairingCode(world, 'alice');
    world.telegram.text(80101, own.code);
    expect((await world.said(80101, 'so that code was not used')).text).toContain('If this is not your account, send /unpair');
    // From another chat, /unpair is a stranger's: nothing of this one changes.
    world.telegram.text(80102, '/unpair');
    await world.said(80102, STRANGER);
    expect(await isPaired(world, 'bert')).toBe(true);
    world.telegram.text(80101, '/unpair');
    await world.said(80101, 'This chat is no longer paired with @bert on Example');
    expect(await isPaired(world, 'bert')).toBe(false);
    expect((await messagesOf(world, 'bert')).map(({ role, textSaid }) => [role, textSaid?.code])).toEqual([['notice', 'channel.telegram.unpaired_by_chat']]);
    // The person's own code, which the refusal left open, pairs the chat with their account.
    world.telegram.text(80101, own.code);
    await world.said(80101, 'paired with @alice');
    expect(await isPaired(world, 'alice')).toBe(true);
  });
});

it('the server’s own sentences go out as they are, also with a handle that a reader would take marks from, and in the account’s language', async () => {
  await world.addUser('x-_y_');
  await pairTelegram(world, world.telegram, 'x-_y_', 75021);
  const { text, body } = world.telegram.to(75021).at(-1)!;
  expect(text).toBe(
    'This chat is now paired with @x-_y_ on Example. What you write here goes to the assistant of @x-_y_, as if typed on that board, and its answers come back here. It all passes through Telegram’s servers. If this is not your account, send /unpair. To end it later, send /unpair, or unpair in Settings, Notifications.',
  );
  expect(body).not.toHaveProperty('entities');
  expect(body).not.toHaveProperty('parse_mode');
  expect((await world.api('PUT', '/api/me', { as: 'bert', body: { language: 'de' } })).status).toBe(200);
  world.telegram.text(75022, (await pairingCode(world, 'bert')).code);
  await world.said(75022, 'Dieser Chat ist jetzt mit @bert auf Example verbunden');
});

it('a chat paired with an account the administrator suspended can still leave', async () => {
  await pairTelegram(world, world.telegram, 'alice', 80401);
  await world.admin('suspend', 'alice');
  world.telegram.text(80401, '/unpair');
  await world.said(80401, 'This chat is no longer paired with @alice');
  // Lifting the suspension brings nothing of the chat back.
  await world.admin('unsuspend', 'alice');
  await world.session('alice');
  expect(await isPaired(world, 'alice')).toBe(false);
});

it('a page without a session may know that the server has a bot and pages, never more of the bot; a server without them leaves each out', async () => {
  await pairingCode(world, 'alice');
  const options = async (on: World) => (await on.api<Record<string, unknown>>('GET', '/api/signin/options')).body;
  expect(await options(world)).toMatchObject({ telegram: true, pages: true });
  expect(JSON.stringify(await options(world))).not.toContain(STAND_IN_BOT);
  const without = await options(await createWorld({ env: { PAGES: 'off' } }));
  expect(['telegram' in without, 'pages' in without]).toEqual([false, false]);
});
