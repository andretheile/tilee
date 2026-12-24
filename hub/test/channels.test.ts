// Channels, against the stand-in for Telegram's API (telegram-stand-in.ts),
// which these tests start themselves on 127.0.0.1, and the stand-in relay for mail: pairing with the
// code, a wrong and an expired code, an unknown chat; a message in becomes a run and its answer goes
// back to that chat and stands on the board; a routine with `tell` reaches the channel, one without
// does not; bin/board tell from an assistant's run, refused from a builder's and from a script; every
// limit; the token in no log, listing or backup; unpairing; a workspace asleep when a message comes in;
// and a restart that neither loses nor repeats a message.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { cutForChannel, LATE_MS, safeName, tooLargeText, typeByBytes } from '../src/channels.ts';
import { loadConfig } from '../src/config.ts';
import { internetSettings } from '../src/models.ts';
import { cleanDetail } from '../src/telegram.ts';
import type { ChannelsResponse, ChatMessage, ChatResponse, TelegramPairingResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, tempDir, type EventStream } from './helpers.ts';
import { createMailWorld, type MailWorld } from './mail-world.ts';
import { STAND_IN_BOT, STAND_IN_TOKEN, TelegramStandIn } from './telegram-stand-in.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

const TIMES = { pollSeconds: 1, backoffMs: [60, 120, 240], refusedMs: 400, conflictMs: 300, emptyMinMs: 250, requestMs: 1500, outboxEveryMs: 100 };

let telegram: TelegramStandIn;
let tokenFile: string;
let world: World;
let runner: EventStream;
let skew = 0;

beforeAll(async () => {
  tokenFile = path.join(await tempDir('hub-telegram-secret-'), 'telegram-token');
  fs.writeFileSync(tokenFile, `${STAND_IN_TOKEN}\n`, { mode: 0o600 });
});

async function startWorld(extra: Parameters<typeof createWorld>[0] = {}): Promise<World> {
  const made = await createWorld({
    now: () => Date.now() + skew,
    routineTickMs: 0,
    triggerTimeoutMs: 60_000,
    telegramTimes: TIMES,
    telegramOfflineWaitMs: 300,
    // Files of at most 1 MB, so that a file larger than allowed is small enough for a test.
    uploadMaxBytes: 1024 * 1024,
    ...extra,
    config: { appName: 'Example', telegram: { tokenFile, apiUrl: telegram.url }, ...extra.config },
  });
  made.hub.context.server!.channels.start();
  return made;
}

async function ready(handle: string): Promise<void> {
  world.addUser(handle);
  await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT });
  await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } });
  await world.api('PUT', '/api/workspace/snapshot/draft', { token: handle, body: { commit: 'abc1234', files: boardFiles() } });
}

beforeEach(async () => {
  skew = 0;
  telegram = await TelegramStandIn.start();
  world = await startWorld();
  await ready('alice');
  runner = await world.runner('alice');
  // The bot's name, which getMe gives once the loop runs.
  await vi.waitFor(() => expect(server().channels.state(idFor('alice')).telegram?.bot).toBe(STAND_IN_BOT), { timeout: 3000 });
});
afterEach(async () => {
  await world.close();
  await telegram.close();
});

const server = () => world.hub.context.server!;
const channels = async (handle = 'alice') => (await world.api<ChannelsResponse>('GET', '/api/channels', { as: handle })).body;
const pairing = async (handle = 'alice') => {
  const res = await world.api<TelegramPairingResponse>('POST', '/api/channels/telegram/pairing', { as: handle });
  expect(res.status).toBe(201);
  return res.body;
};
const STRANGER = 'this bot answers only people who paired it with their account';
const lastTo = (chat: number) => telegram.to(chat).at(-1)?.text ?? '';
const waitText = (chat: number, part: string) => telegram.waitFor(() => telegram.to(chat).find((m) => m.text.includes(part)));

/** Pairs `handle` with `chat`, as a person does: the code from Settings, sent to the bot. */
async function paired(chat: number, handle = 'alice'): Promise<void> {
  const { code } = await pairing(handle);
  telegram.text(chat, code);
  await waitText(chat, `paired with @${handle}`);
}

async function triggerOf(run: string): Promise<Record<string, any>> {
  return (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === run)).data as Record<string, any>;
}
const agentRuns = () => runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run').map((e) => e.data as Record<string, any>);
async function answerRun(trigger: Record<string, any>, text: string): Promise<void> {
  await world.answer('alice', trigger.id, true);
  const res = await world.api('POST', `/api/workspace/runs/${trigger.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text, error: null, commit: null }] } });
  expect(res.status).toBe(200);
}
const board = async (conversation = 'assistant') => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body.messages as ChatMessage[];

describe('pairing', () => {
  it('a code shown to a signed-in session pairs the chat that sends it, once; the bot says so in the account’s language', async () => {
    expect((await world.api('POST', '/api/channels/telegram/pairing', { token: 'alice' })).status).toBe(403);
    expect((await world.api('GET', '/api/channels', { token: 'alice' })).status).toBe(403);
    const made = await pairing();
    expect(made.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(made.link).toBe(`https://t.me/${STAND_IN_BOT}?start=${made.code.replace(/-/g, '')}`);
    const before = await channels();
    expect(before.telegram).toMatchObject({ paired: false, pairingUntil: made.expiresAt, bot: STAND_IN_BOT });
    // The code is shown once, in the answer that made it: not in what the page reads again, nor in the database.
    expect(JSON.stringify(before)).not.toContain(made.code.replace(/-/g, ''));
    expect(fs.readFileSync(path.join(world.dataDir, 'hub.sqlite')).includes(made.code.replace(/-/g, ''))).toBe(false);
    telegram.text(70001, `/start ${made.code.replace(/-/g, '').toLowerCase()}`);
    await waitText(70001, 'paired with @alice on Example');
    expect(telegram.to(70001)[0]!.body).not.toHaveProperty('parse_mode');
    expect((await channels()).telegram).toMatchObject({ paired: true, pairingUntil: null });
    // Used up: another chat that sends it is a stranger, and the first chat stays alice's.
    telegram.text(70002, made.code);
    await waitText(70002, STRANGER);
    expect((await channels()).telegram?.paired).toBe(true);
    // German, for an account that chose it.
    await ready('bert');
    server().accounts.setLanguage(idFor('bert'), 'de');
    const german = await pairing('bert');
    telegram.text(70003, german.code);
    await waitText(70003, 'Dieser Chat ist jetzt mit @bert auf Example verbunden');
  });

  it('a wrong code, an expired code, an unknown chat and a group get the fixed sentence or nothing, and nothing of them is kept', async () => {
    const chat = 987_654_321_012;
    telegram.text(chat, 'ABCD-EFGH-JKLM');
    await waitText(chat, STRANGER);
    telegram.text(chat, 'hello there');
    await telegram.waitFor(() => telegram.to(chat).length === 2);
    expect(lastTo(chat)).toContain(STRANGER);
    const { code } = await pairing();
    skew = 10 * 60_000 + 1000;
    telegram.text(chat, code);
    await telegram.waitFor(() => telegram.to(chat).length === 3);
    expect(lastTo(chat)).toContain(STRANGER);
    expect((await channels()).telegram?.paired).toBe(false);
    // A group with a good code: answered not at all, paired with nothing.
    skew = 0;
    const fresh = await pairing();
    telegram.text(-100_222_333, fresh.code, 'group');
    telegram.text(-100_222_333, fresh.code, 'channel');
    const marker = telegram.text(70010, 'after the group');
    await telegram.waitFor(() => (server().db.prepare('SELECT next FROM telegram_offset').get() as { next: number }).next > marker);
    expect(telegram.to(-100_222_333)).toEqual([]);
    expect((await channels()).telegram?.paired).toBe(false);
    // Nothing of a stranger is kept: no row names it, and the database file does not hold its number.
    const db = fs.readFileSync(path.join(world.dataDir, 'hub.sqlite'));
    const wal = fs.existsSync(path.join(world.dataDir, 'hub.sqlite-wal')) ? fs.readFileSync(path.join(world.dataDir, 'hub.sqlite-wal')) : Buffer.alloc(0);
    for (const file of [db, wal]) expect(file.includes(String(chat))).toBe(false);
    for (const table of ['channel_links', 'telegram_inbox', 'telegram_outbox']) expect(server().db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  });

  it('wrong codes are limited per chat and in all: past the limit even the right code pairs nothing', async () => {
    const { code } = await pairing();
    for (let i = 0; i < 5; i++) telegram.text(71000, `WRNG-XYZA-BCD${'EFGHJ'[i]}`);
    telegram.text(71000, code);
    const last = telegram.text(71001, 'marker');
    await telegram.waitFor(() => (server().db.prepare('SELECT next FROM telegram_offset').get() as { next: number }).next > last);
    expect((await channels()).telegram?.paired).toBe(false);
    // Another chat with the same code pairs.
    telegram.text(71002, code);
    await waitText(71002, 'paired with @alice');
    // In all: twenty chats with five wrong codes each shut nothing; a fresh chat with a right code pairs.
    await world.api('DELETE', '/api/channels/telegram', { as: 'alice' });
    const again = await pairing();
    for (let chat = 0; chat < 20; chat++) for (let i = 0; i < 5; i++) telegram.text(72000 + chat, `ZZZZ-ZZZZ-ZZZ${'ABCDE'[i]}`);
    telegram.text(73000, again.code);
    await waitText(73000, 'paired with @alice');
    // The fixed sentence has a budget for the whole server: far fewer than a hundred answers went out.
    const strangers = telegram.sent.filter((m) => m.text.includes(STRANGER)).length;
    expect(strangers).toBeLessThanOrEqual(30);
  });

  it('5,000 wrong codes from all chats together in 10 minutes, and then even a right code pairs nothing; an ordinary word is no try', async () => {
    const { code } = await pairing();
    // A paired person's words of eight or twelve letters reach the assistant and count for nothing.
    await ready('bert');
    await world.runner('bert');
    await paired(74500, 'bert');
    const words = ['TRAMPLED', 'GRASSHOPPERS', 'BREAKFASTXYZ now'];
    for (const word of words) telegram.text(74500, word);
    // 1,000 chats with five wrong codes each.
    for (let chat = 0; chat < 1000; chat++) for (let i = 0; i < 5; i++) telegram.text(1_000_000 + chat, `QQQQ-QQQQ-QQQ${'ABCDE'[i]}`);
    telegram.text(73100, code);
    const end = telegram.text(73101, 'marker');
    await telegram.waitFor(() => (server().db.prepare('SELECT next FROM telegram_offset').get() as { next: number }).next > end, 20_000);
    expect((await channels()).telegram?.paired).toBe(false);
    await vi.waitFor(async () => expect((await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'bert' })).body.messages.filter((m) => m.role === 'user').map((m) => m.text)).toEqual(expect.arrayContaining(['TRAMPLED'])), { timeout: 5000 });
  }, 40_000);

  it('pairing again replaces the chat, and the board says so; a paired chat stays its account’s; unpairing forgets the number and says so', async () => {
    await ready('bert');
    await paired(74001);
    await paired(74002);
    telegram.text(74001, 'are you there?');
    await waitText(74001, STRANGER);
    expect((await board()).filter((m) => m.notice === 'channel').map((m) => m.textSaid?.code)).toEqual(['channel.telegram.replaced']);
    // Another account's code, from a chat that is alice's (a link someone sent her): refused, naming alice; nothing moves.
    const bait = await pairing('bert');
    telegram.text(74002, `/start ${bait.code.replace(/-/g, '')}`);
    await waitText(74002, 'This chat is paired with @alice on Example, so that code was not used');
    expect(lastTo(74002)).toContain('unpair it first on the board of @alice, in Settings, Notifications');
    expect((await channels('alice')).telegram?.paired).toBe(true);
    expect((await channels('bert')).telegram?.paired).toBe(false);
    telegram.text(74002, 'my door code is 4711');
    const run = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run')).data as Record<string, any>;
    expect(run.mode).toBe('assistant');
    expect((await board()).some((m) => m.role === 'user' && m.text === 'my door code is 4711')).toBe(true);
    // Its own code pairs it again, and nothing leaves.
    const own = await pairing();
    telegram.text(74002, own.code);
    await telegram.waitFor(() => telegram.to(74002).filter((m) => m.text.includes('paired with @alice')).length === 2);
    expect((await board()).filter((m) => m.notice === 'channel').length).toBe(1);
    // Unpairing: the number is forgotten, the board says so, and the chat may then be bert's.
    const res = await world.api<ChannelsResponse>('DELETE', '/api/channels/telegram', { as: 'alice' });
    expect(res.body.telegram?.paired).toBe(false);
    expect((await board()).filter((m) => m.notice === 'channel').map((m) => m.textSaid?.code)).toEqual(['channel.telegram.replaced', 'channel.telegram.unpaired']);
    expect(server().db.prepare("SELECT COUNT(*) AS n FROM channel_links WHERE chat_id = '74002'").get()).toEqual({ n: 0 });
    telegram.text(74002, 'hello?');
    await waitText(74002, STRANGER);
    telegram.text(74002, bait.code);
    await waitText(74002, 'paired with @bert');
  });
});

describe('messages in and answers out', () => {
  it('a message of a paired chat is a run of the assistant; its answer goes back to that chat with its Markdown as entities and stands on the board, the message marked', async () => {
    await paired(75001);
    telegram.text(75001, 'What is on today? *bold* <b>x</b>');
    const trigger = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run');
    const run = trigger.data as Record<string, any>;
    expect(run).toMatchObject({ mode: 'assistant', origin: 'chat' });
    await answerRun(run, 'Two meetings. **Bring** the [report](https://example.org/x).');
    const answer = await waitText(75001, 'Two meetings.');
    expect(answer.text).toBe('Two meetings. Bring the report.');
    expect(answer.body.entities).toEqual([
      { type: 'bold', offset: 14, length: 5 },
      { type: 'text_link', offset: 24, length: 6, url: 'https://example.org/x' },
    ]);
    expect(answer.body).not.toHaveProperty('parse_mode');
    expect(answer.body.link_preview_options).toEqual({ is_disabled: true });
    const messages = await board();
    expect(messages.find((m) => m.role === 'user')).toMatchObject({ text: 'What is on today? *bold* <b>x</b>', channel: 'telegram' });
    expect(messages.find((m) => m.role === 'agent')).toMatchObject({ text: 'Two meetings. **Bring** the [report](https://example.org/x).' });
    expect((await board('builder')).length).toBe(0);
  });

  it('an answer with a title, bold and a list reaches sendMessage as its text and entities, never with a parse mode', async () => {
    await paired(75011);
    telegram.text(75011, 'What is on today?');
    const run = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run')).data as Record<string, any>;
    await answerRun(run, '## Today 😀\n\n- **9:00** stand-up\n- lunch with @ann_example\n\nSee `notes_2026.md`.');
    const answer = await waitText(75011, 'Today');
    expect(answer.body).toEqual({
      chat_id: '75011',
      text: 'Today 😀\n\n• 9:00 stand-up\n• lunch with @ann_example\n\nSee notes_2026.md.',
      entities: [
        { type: 'bold', offset: 0, length: 8 },
        { type: 'bold', offset: 12, length: 4 },
        { type: 'code', offset: 57, length: 13 },
      ],
      link_preview_options: { is_disabled: true },
    });
    // The board keeps the answer as it was written.
    expect((await board()).find((m) => m.role === 'agent')?.text).toBe('## Today 😀\n\n- **9:00** stand-up\n- lunch with @ann_example\n\nSee `notes_2026.md`.');
  });

  it('the hub’s own sentences go out as they are, also with a handle a reader would take marks from', async () => {
    await ready('x-_y_');
    await paired(75021, 'x-_y_');
    const sentence = telegram.to(75021).at(-1)!;
    expect(sentence.text).toBe(
      'This chat is now paired with @x-_y_ on Example. What you write here goes to the assistant of @x-_y_, as if typed on that board, and its answers come back here. It all passes through Telegram’s servers. If this is not your account, send /unpair. To end it later, send /unpair, or unpair in Settings, Notifications.',
    );
    expect(sentence.body).not.toHaveProperty('entities');
    expect(sentence.body).not.toHaveProperty('parse_mode');
    // A command's answer is the hub's own as well: its Markdown is read into plain text, without entities.
    telegram.text(75021, '/help');
    const help = await waitText(75021, '/model');
    expect(help.text).not.toContain('`');
    expect(help.text).toContain('• /help');
    expect(help.body).not.toHaveProperty('entities');
  });

  it('the commands: /new, /help and /stop work as on the board, /model, /effort and /web are refused in words, and none reaches the builder', async () => {
    await paired(75101);
    telegram.text(75101, '/new');
    await waitText(75101, 'New conversation');
    telegram.text(75101, '/help');
    await waitText(75101, '/model');
    for (const command of ['/model opus', '/effort high', '/web open']) {
      telegram.text(75101, command);
      await waitText(75101, `${command.split(' ')[0]} changes a setting`);
    }
    expect(internetSettings(await world.records('alice')).assistant).not.toBe('open');
    telegram.text(75101, '/start');
    await waitText(75101, 'This chat is paired with @alice');
    expect(agentRuns()).toEqual([]);
    expect((await board('builder')).length).toBe(0);
  });

  it('refuses in words what the board refuses: an offline workspace, a full queue, a sticker; a message from before a long absence is not run', async () => {
    await paired(75201);
    telegram.message(75201, { sticker: { file_id: 'sticker1' } });
    await waitText(75201, 'Only text, pictures and files');
    telegram.message(75201, { text: 'turn the heating on', date: Math.floor((Date.now() - LATE_MS - 60_000) / 1000) });
    await waitText(75201, 'too late to act on');
    runner.close();
    await vi.waitFor(() => expect(server().triggers.isOnline(idFor('alice'))).toBe(false));
    telegram.text(75201, 'hello');
    await waitText(75201, 'your workspace is not running');
    expect((await board()).filter((m) => m.role === 'user')).toEqual([]);
  });

  it('a file sent to the bot is an attachment, its type taken from its bytes; one larger than allowed is refused before and while it is read', async () => {
    world.separateUsers('alice');
    expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1000, database: 2000, limit: 8 * 1024 ** 3, over: false } })).status).toBe(200);
    await paired(75301);
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    telegram.file('doc_html', html);
    telegram.message(75301, { document: { file_id: 'doc_html', file_name: 'holiday.png', file_size: html.length, mime_type: 'image/png' }, caption: 'look' });
    const run = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run').catch((e) => {
      throw new Error(`${e}: ${JSON.stringify(telegram.to(75301).map((m) => m.text))} ${world.log.filter((l) => l.startsWith('telegram')).join(' | ')}`);
    })).data as Record<string, any>;
    // The name stays a label; the type is what its bytes are, not what Telegram or the name say.
    expect(run.attachments).toEqual([expect.objectContaining({ name: 'holiday.png', type: 'text/plain', size: html.length })]);
    expect((await board()).find((m) => m.role === 'user')).toMatchObject({ text: 'look', channel: 'telegram', attachments: [expect.objectContaining({ name: 'holiday.png' })] });
    // Declared small, sent large: cut off while it is read.
    telegram.file('doc_lie', Buffer.alloc(3 * 1024 * 1024, 0x41), 100);
    telegram.message(75301, { document: { file_id: 'doc_lie', file_size: 100 } });
    await waitText(75301, 'larger than');
    // Declared too large: not fetched at all.
    telegram.message(75301, { document: { file_id: 'doc_big', file_size: 30 * 1024 * 1024 } });
    await waitText(75301, 'larger than');
    expect(telegram.seen.some((s) => s.method === 'getFile' && s.body.file_id === 'doc_big')).toBe(false);
    expect(typeByBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBe('image/png');
    expect(typeByBytes(Buffer.from([0, 1, 2, 3]))).toBe('application/octet-stream');
  });

  it('a workspace asleep when a message comes in is woken first, and the message waits for it', async () => {
    await paired(75401);
    let wake!: () => void;
    const woken = new Promise<void>((resolve) => (wake = resolve));
    const awake = vi.spyOn(server().sleep, 'awake').mockImplementation(async () => {
      await woken;
      return true;
    });
    telegram.text(75401, 'good morning');
    await vi.waitFor(() => expect(awake).toHaveBeenCalledWith(idFor('alice'), 'chat'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(agentRuns()).toEqual([]);
    wake();
    const trigger = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run');
    expect(trigger.data).toMatchObject({ mode: 'assistant' });
  });

  it('a restart of the hub neither loses a message that arrived nor carries it out twice, also when Telegram sends it again', async () => {
    await paired(75501);
    const hold = vi.spyOn(server().sleep, 'awake').mockImplementation(() => new Promise(() => {}));
    const id = telegram.text(75501, 'remember the milk');
    await telegram.waitFor(() => (server().db.prepare('SELECT next FROM telegram_offset').get() as { next: number }).next > id);
    hold.mockRestore();
    const dataDir = world.dataDir;
    await world.close();
    // Telegram has it again, and sends what it has whatever the offset says.
    telegram.repeat = true;
    world = await startWorld({ dataDir });
    world.session('alice');
    runner = await world.runner('alice');
    const trigger = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run');
    await answerRun(trigger.data as Record<string, any>, 'Noted.');
    await waitText(75501, 'Noted.');
    await new Promise((resolve) => setTimeout(resolve, TIMES.emptyMinMs * 3));
    expect((await board()).filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['remember the milk']);
    expect(agentRuns().length).toBe(1);
  });
});

describe('Telegram away, refusing or hostile', () => {
  it('backs off after failures, waits retry_after, survives garbage and a huge answer, and never polls in a busy loop', async () => {
    telegram.hostile('getUpdates', { kind: 'refuse', status: 502 }, 3);
    await telegram.waitFor(() => telegram.count('getUpdates') >= 5, 4000);
    // After the first refusal 60 ms, after the second 120, after the third 240: the next request comes no sooner.
    const polls = telegram.seen.filter((s) => s.method === 'getUpdates');
    const refused = polls.map((s, i) => (s.hostile ? i : -1)).filter((i) => i >= 0);
    expect(refused.length).toBe(3);
    refused.forEach((i, n) => expect(polls[i + 1]!.at - polls[i]!.at).toBeGreaterThanOrEqual(TIMES.backoffMs[n]! - 10));
    telegram.hostile('getUpdates', { kind: 'refuse', status: 429, retryAfter: 1 });
    const limited = await telegram.waitFor(() => telegram.seen.filter((s) => s.method === 'getUpdates' && s.hostile).at(3), 3000);
    const next = await telegram.waitFor(() => telegram.seen.find((s) => s.method === 'getUpdates' && s.at > limited.at), 3000);
    expect(next.at - limited.at).toBeGreaterThanOrEqual(990);
    telegram.hostile('getUpdates', { kind: 'garbage' });
    telegram.hostile('getUpdates', { kind: 'huge' });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await paired(76001);
    // Too large together: asked for again one update at a time, not counted as a failure.
    expect(world.log.some((line) => line.startsWith('telegram.answer-too-large'))).toBe(true);
    expect(world.log.some((line) => line.startsWith('telegram.poll-failed invalid'))).toBe(true);
  });

  it('an answer that comes at once with nothing in it is followed by a wait: at most a few polls a second', async () => {
    await world.close();
    world = await startWorld({ telegramTimes: { ...TIMES, pollSeconds: 0 } });
    const from = telegram.count('getUpdates');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(telegram.count('getUpdates') - from).toBeLessThanOrEqual(1000 / TIMES.emptyMinMs + 1);
  });

  it('a send refused with 429 goes once after retry_after; one that may have arrived is not sent again, and the board says so', async () => {
    await paired(76101);
    telegram.hostile('sendMessage', { kind: 'refuse', status: 429, retryAfter: 1 });
    const began = Date.now();
    server().channels.runEnded(await world.records('alice'), { id: 'run_x1', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'first', failure: null, via: 'telegram' });
    await waitText(76101, 'first');
    expect(Date.now() - began).toBeGreaterThanOrEqual(950);
    expect(telegram.to(76101).filter((m) => m.text === 'first').length).toBe(1);
    telegram.hostile('sendMessage', { kind: 'hang' });
    server().channels.runEnded(await world.records('alice'), { id: 'run_x2', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'second', failure: null, via: 'telegram' });
    await vi.waitFor(async () => expect((await board()).some((m) => m.notice === 'channel' && m.textSaid?.code === 'channel.telegram.perhaps')).toBe(true), { timeout: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(telegram.sent.filter((m) => m.text === 'second')).toEqual([]);
  });

  it('a message with entities that Telegram refuses with 400 goes once more at once without them; refused again, the board says so; a 429 keeps its entities', async () => {
    await paired(76201);
    const outbox = () => server().db.prepare("SELECT COUNT(*) AS n FROM telegram_outbox WHERE chat_id = '76201'").get();
    const notices = async () => (await board()).filter((m) => m.notice === 'channel').map((m) => m.textSaid?.code);
    const tries = (text: string) => telegram.seen.filter((s) => s.method === 'sendMessage' && s.body.text === text);
    telegram.hostile('sendMessage', { kind: 'refuse', status: 400, description: "Bad Request: can't parse entities" });
    server().channels.runEnded(await world.records('alice'), { id: 'run_e1', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'a **bold** one', failure: null, via: 'telegram' });
    const plain = await waitText(76201, 'a bold one');
    expect(plain.body).toEqual({ chat_id: '76201', text: 'a bold one', link_preview_options: { is_disabled: true } });
    expect(tries('a bold one').map((s) => s.body.entities)).toEqual([[{ type: 'bold', offset: 2, length: 4 }], undefined]);
    expect(outbox()).toEqual({ n: 0 });
    expect(world.log.filter((l) => l.startsWith('telegram.entities-refused'))).toEqual(["telegram.entities-refused @alice: refused 400 Bad Request: can't parse entities"]);
    expect(world.log.join('\n')).not.toContain('bold one');
    expect(await notices()).toEqual([]);
    // Refused without entities too: as any refused message.
    telegram.hostile('sendMessage', { kind: 'refuse', status: 400 }, 2);
    server().channels.runEnded(await world.records('alice'), { id: 'run_e2', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'a *second* one', failure: null, via: 'telegram' });
    await vi.waitFor(async () => expect(await notices()).toEqual(['channel.telegram.refused']), { timeout: 4000 });
    expect(tries('a second one').length).toBe(2);
    expect(outbox()).toEqual({ n: 0 });
    // A 429 is not a refusal of the entities: the message goes after retry_after, with them.
    telegram.hostile('sendMessage', { kind: 'refuse', status: 429, retryAfter: 1 });
    server().channels.runEnded(await world.records('alice'), { id: 'run_e3', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'a ~~third~~ one', failure: null, via: 'telegram' });
    const third = await waitText(76201, 'a third one');
    expect(third.body.entities).toEqual([{ type: 'strikethrough', offset: 2, length: 5 }]);
    expect(tries('a third one').map((s) => s.body.entities)).toEqual([[{ type: 'strikethrough', offset: 2, length: 5 }], [{ type: 'strikethrough', offset: 2, length: 5 }]]);
  });

  it('line ends go to Telegram as "\\n", the entities counted on that text', async () => {
    await paired(76301);
    server().channels.runEnded(await world.records('alice'), { id: 'run_c1', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: '# Title\r\n\r\n- **one**\r- two\r\nplain', failure: null, via: 'telegram' });
    const answer = await waitText(76301, 'Title');
    expect(answer.body.text).toBe('Title\n\n• one\n• two\nplain');
    expect(answer.body.entities).toEqual([
      { type: 'bold', offset: 0, length: 5 },
      { type: 'bold', offset: 9, length: 3 },
    ]);
  });

  it('the token is in no log line, error, listing, answer or backup', async () => {
    telegram.hostile('getUpdates', { kind: 'refuse', status: 400, description: `Bad Request: see ${telegram.url}/bot${STAND_IN_TOKEN}/getUpdates for token ${STAND_IN_TOKEN}` }, 2);
    telegram.hostile('getMe', { kind: 'refuse', status: 401 });
    await telegram.waitFor(() => world.log.some((line) => line.includes('[token]')), 4000);
    await paired(76201);
    telegram.hostile('sendMessage', { kind: 'refuse', status: 403, description: `Forbidden: bot${STAND_IN_TOKEN} was blocked` });
    server().channels.runEnded(await world.records('alice'), { id: 'run_x3', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'blocked?', failure: null, via: 'telegram' });
    await vi.waitFor(async () => expect((await board()).some((m) => m.textSaid?.code === 'channel.telegram.refused')).toBe(true));
    // A wrong token: refused by "Telegram", and the loop waits long.
    const secret = STAND_IN_TOKEN.split(':')[1]!;
    const answers = [JSON.stringify(await channels()), JSON.stringify(await board()), JSON.stringify(await pairing())];
    const out: string[] = [];
    for (const command of [['load'], ['busy'], ['mail-status']]) runAdmin(command, world.hub.config, { out: (l) => out.push(l), err: (l) => out.push(l) });
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) (entry.isDirectory() ? walk : (f: string) => files.push(f))(path.join(dir, entry.name));
    };
    walk(world.dataDir);
    for (const text of [...world.log, ...answers, ...out, JSON.stringify(world.hub.config)]) expect(text).not.toContain(secret);
    for (const file of files) expect(fs.readFileSync(file).includes(secret), file).toBe(false);
    expect(cleanDetail(`at /bot${STAND_IN_TOKEN}/x and 987654321:${'a'.repeat(40)}`, STAND_IN_TOKEN)).not.toMatch(/[A-Za-z0-9_-]{30}/);
    // The settings: a token in the environment is refused; the message of a bad file never holds its text.
    expect(() => loadConfig({ MODE: 'server', TELEGRAM_TOKEN: STAND_IN_TOKEN })).toThrow(/never in the environment/);
    const bad = path.join(path.dirname(tokenFile), 'bad-token');
    fs.writeFileSync(bad, `not-a-token ${secret}`);
    let message = '';
    try {
      loadConfig({ MODE: 'server', TELEGRAM_TOKEN_FILE: bad });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/holds no bot token/);
    expect(message).not.toContain(secret);
    expect(() => loadConfig({ MODE: 'server', TELEGRAM_TOKEN_FILE: tokenFile, TELEGRAM_API_URL: 'https://evil.example' })).toThrow(/TELEGRAM_API_URL must be/);
    expect(loadConfig({ MODE: 'server', TELEGRAM_TOKEN_FILE: tokenFile }).telegram).toEqual({ tokenFile, apiUrl: 'https://api.telegram.org' });
  });
});

describe('limits', () => {
  it('40 a day per account and channel, then the board says that a message was not sent and why; 4,000 characters, cut with a line', async () => {
    await paired(77001);
    const long = `${'word '.repeat(1200)}end`;
    server().channels.runEnded(await world.records('alice'), { id: 'run_l0', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: long, failure: null, via: 'telegram' });
    const cut = await waitText(77001, 'The rest is on the board.');
    expect([...cut.text].length).toBeLessThanOrEqual(4000);
    const left = 40 - (await channels()).telegram!.sentToday;
    for (let i = 0; i < left; i++) server().channels.runEnded(await world.records('alice'), { id: `run_l${i + 1}`, conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: `n${i}`, failure: null, via: 'telegram' });
    server().channels.runEnded(await world.records('alice'), { id: 'run_over', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'one too many', failure: null, via: 'telegram' });
    await telegram.waitFor(() => telegram.to(77001).length === 40, 8000);
    const notice = (await board()).find((m) => m.notice === 'channel');
    expect(notice).toMatchObject({ channel: 'telegram', textSaid: { code: 'channel.telegram.daily_limit' } });
    expect(notice?.text).toContain('40 messages went there today');
    expect(telegram.sent.some((m) => m.text === 'one too many')).toBe(false);
    // The next day in the account's time zone, again.
    skew = 24 * 60 * 60_000;
    server().channels.runEnded(await world.records('alice'), { id: 'run_next', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'a new day', failure: null, via: 'telegram' });
    await waitText(77001, 'a new day');
  });
});

describe('a routine’s result', () => {
  it('a routine with tell reaches the channel, one without does not; only the person sets it, a builder asks and the person agrees', async () => {
    await paired(78001);
    const telling = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Brief me.', schedule: { kind: 'daily', times: ['07:00'] }, tell: ['telegram'] } });
    expect(telling.body).toMatchObject({ tell: ['telegram'], wantsTell: [] });
    const silent = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Quiet one', prompt: 'Check.', schedule: { kind: 'daily', times: ['08:00'] } } });
    for (const [routine, answer] of [[silent.body.id, 'Nothing for the phone'], [telling.body.id, 'Rain at noon.']] as const) {
      const started = await world.api('POST', `/api/routines/${routine}/run`, { as: 'alice' });
      expect(started.status).toBe(202);
      await answerRun(await triggerOf(started.body.run.id), answer);
    }
    await waitText(78001, 'Rain at noon.');
    expect(lastTo(78001)).toBe('Morning\n\nRain at noon.');
    expect(telegram.sent.some((m) => m.text.includes('Nothing for the phone'))).toBe(false);
    // A token: may not set it, a builder's may ask, an assistant's may not; the person answers.
    expect((await world.api('POST', '/api/routines', { token: 'alice', body: { title: 'T', prompt: 'p', schedule: { kind: 'daily', times: ['09:00'] }, tell: ['telegram'] } })).body.error.code).toBe('tell_needs_user');
    const builder = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'build', conversation: 'builder' } });
    const bt = await triggerOf(builder.body.run.id);
    await world.answer('alice', bt.id, true);
    const asked = await world.api('PATCH', `/api/routines/${silent.body.id}`, { headers: { authorization: `Bearer ${bt.runToken}` }, body: { wantsTell: ['telegram'] } });
    expect(asked.body).toMatchObject({ tell: [], wantsTell: ['telegram'] });
    const assistant = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'hi', conversation: 'assistant' } });
    const at = await triggerOf(assistant.body.run.id);
    await world.answer('alice', at.id, true);
    expect((await world.api('PATCH', `/api/routines/${silent.body.id}`, { headers: { authorization: `Bearer ${at.runToken}` }, body: { wantsTell: ['mail'] } })).body.error.code).toBe('tell_needs_builder');
    // A builder's change of what the routine does makes its telling a question again.
    const changed = await world.api('PATCH', `/api/routines/${telling.body.id}`, { headers: { authorization: `Bearer ${bt.runToken}` }, body: { prompt: 'Brief me twice.' } });
    expect(changed.body).toMatchObject({ tell: [], wantsTell: ['telegram'] });
    const agreed = await world.api('PATCH', `/api/routines/${silent.body.id}`, { as: 'alice', body: { tell: ['telegram'], wantsTell: [] } });
    expect(agreed.body).toMatchObject({ tell: ['telegram'], wantsTell: [] });
  });
});

describe('bin/board tell', () => {
  it('from an assistant’s run reaches the channels switched on for it; a builder’s run, a script’s token and a run without channels are refused', async () => {
    await paired(79001);
    const assistant = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'remind me', conversation: 'assistant' } });
    const at = await triggerOf(assistant.body.run.id);
    await world.answer('alice', at.id, true);
    const tell = (token: string, run: string, body: unknown) => world.api('POST', `/api/workspace/runs/${run}/tell`, { headers: { authorization: `Bearer ${token}` }, body });
    expect((await tell(at.runToken, at.run, { text: 'Leave now.' })).body.error.code).toBe('no_channel');
    expect((await world.api('PATCH', '/api/channels/telegram', { as: 'alice', body: { assistant: true } })).body.telegram.assistant).toBe(true);
    const sent = await tell(at.runToken, at.run, { text: 'Leave now.' });
    expect(sent.body).toEqual({ told: [{ channel: 'telegram', sent: true }] });
    await waitText(79001, 'Leave now.');
    expect((await board()).find((m) => m.notice === 'told')).toMatchObject({ text: 'Leave now.', channel: 'telegram', run: at.run });
    expect((await tell(at.runToken, at.run, { text: 'x', files: ['/files/a.png'] })).body.error.message).toContain('file:<id>');
    expect((await tell(at.runToken, at.run, { text: 'x', files: ['file:000000000000000000000000'] })).body.error.code).toBe('unknown_file');
    for (let i = 0; i < 4; i++) expect((await tell(at.runToken, at.run, { text: `again ${i}` })).status).toBe(200);
    expect((await tell(at.runToken, at.run, { text: 'one more' })).body.error.code).toBe('tell_limit');
    // A builder's run token: not on its list; the workspace token (a script's or a job's): not a run.
    const builder = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'build', conversation: 'builder' } });
    const bt = await triggerOf(builder.body.run.id);
    await world.answer('alice', bt.id, true);
    expect((await tell(bt.runToken, bt.run, { text: 'from the builder' })).status).toBe(403);
    expect((await world.api('POST', `/api/workspace/runs/${at.run}/tell`, { token: 'alice', body: { text: 'from a script' } })).body.error.code).toBe('run_token_required');
    expect(telegram.sent.some((m) => m.text.startsWith('from '))).toBe(false);
  });
});

describe('mail as a channel', () => {
  let mail: MailWorld;
  afterEach(async () => {
    await mail?.close();
  });

  it('an account with a confirmed address can be told there, through the mail queue; one without cannot switch it on; nothing comes in by mail', async () => {
    mail = await createMailWorld({ hub: { triggerTimeoutMs: 60_000 } });
    await mail.person('ann', 'ann@example.org');
    await mail.person('ben');
    mail.session('ann');
    mail.session('ben');
    expect((await mail.api('PATCH', '/api/channels/mail', { as: 'ben', body: { on: true } })).body.error.code).toBe('no_address');
    const on = await mail.api<ChannelsResponse>('PATCH', '/api/channels/mail', { as: 'ann', body: { on: true, assistant: true } });
    expect(on.body.mail).toMatchObject({ address: 'ann@example.org', on: true, assistant: true });
    expect(on.body.telegram).toBeNull();
    await mail.api('PUT', '/api/workspace/agents', { token: 'ann', body: REPORT });
    await mail.api('PUT', '/api/agents/active', { as: 'ann', body: { agent: 'claude' } });
    const annRunner = await mail.runner('ann');
    const routine = await mail.api('POST', '/api/routines', { as: 'ann', body: { title: 'Weekly money', prompt: 'Sum it up.', schedule: { kind: 'daily', times: ['07:00'] }, tell: ['mail'] } });
    const started = await mail.api('POST', `/api/routines/${routine.body.id}/run`, { as: 'ann' });
    const trigger = (await annRunner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === started.body.run.id)).data as Record<string, any>;
    await mail.answer('ann', trigger.id, true);
    await mail.api('POST', `/api/workspace/runs/${trigger.run}/events`, { token: 'ann', body: { events: [{ type: 'end', ok: true, text: 'You spent **120 EUR**. {app} stays as typed.\n- See [it](https://example.org/s).', error: null, commit: null }] } });
    const mails = await mail.mailsTo('ann@example.org');
    expect(mails.length).toBe(1);
    expect(mails[0]!.raw).toContain('Subject: Example: Weekly money');
    // A mail is plain text: the Markdown is read into the text a person reads, a link keeps its address.
    expect(mails[0]!.raw).toContain('You spent 120 EUR. {app} stays as typed.');
    expect(mails[0]!.raw).toContain('=E2=80=A2 See it (https://example.org/s).');
    // Lines of the mail's text are wrapped with a soft break ("=" at the end).
    expect(mails[0]!.raw.replace(/=\r?\n/g, '')).toContain('because you switched mail on in Settings, Notifications.');
    expect(mail.log.some((line) => line.includes('120 EUR'))).toBe(false);
    // Off again: nothing more goes.
    await mail.api('PATCH', '/api/channels/mail', { as: 'ann', body: { on: false } });
    server2(mail).channels.runEnded(await mail.records('ann'), { id: 'run_m2', conversation: 'assistant', routine: { id: routine.body.id, title: 'Weekly money' }, status: 'done', startedAt: null, error: null, internet: null, answer: 'again', failure: null, via: null });
    expect((await mail.mailsTo('ann@example.org')).length).toBe(1);
  });
});

const server2 = (w: World) => w.hub.context.server!;

describe('cut texts, updates too large, claimed sends and database errors', () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

  it('a text is cut by UTF-16 units, as Telegram counts, never inside a pair; a file name likewise, and never throws', () => {
    const emoji = cutForChannel('😀'.repeat(5000), 'en');
    expect(emoji.length).toBeLessThanOrEqual(4000);
    expect(emoji).toMatch(/The rest is on the board\.$/);
    expect(lone.test(emoji)).toBe(false);
    for (let pad = 3940; pad < 3970; pad++) {
      const cut = cutForChannel(`${'a'.repeat(pad)}${'😀'.repeat(60)}`, 'de');
      expect(cut.length).toBeLessThanOrEqual(4000);
      expect(lone.test(cut)).toBe(false);
    }
    expect(cutForChannel('😀'.repeat(2000), 'en')).toBe('😀'.repeat(2000));
    const name = safeName(`${'a'.repeat(999)}😀.txt`);
    expect(name).toBe('a'.repeat(255));
    expect(safeName(`\uD83Dnotes.txt`)).toBe('notes.txt');
    expect(safeName(`${'😀'.repeat(300)}`)).toBe('😀'.repeat(255));
  });

  it('a message whose file has a name cut inside a pair still reaches the assistant, with its file', async () => {
    world.separateUsers('alice');
    expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1000, database: 2000, limit: 8 * 1024 ** 3, over: false } })).status).toBe(200);
    await paired(78501);
    telegram.file('doc_long', Buffer.from('hello'));
    telegram.message(78501, { document: { file_id: 'doc_long', file_name: `${'a'.repeat(999)}😀.txt`, file_size: 5 }, caption: 'my notes' });
    const run = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run')).data as Record<string, any>;
    expect(run.attachments).toEqual([expect.objectContaining({ name: 'a'.repeat(255), type: 'text/plain', size: 5 })]);
    expect(world.log.some((line) => line.startsWith('telegram.update-skipped'))).toBe(false);
  });

  it('an answer too large is asked for one update at a time, and an update too large alone is passed over with a log line and one sentence to its chat', async () => {
    await paired(78601);
    telegram.message(78601, { text: 'x'.repeat(9 * 1024 * 1024) });
    telegram.text(78601, 'after the big one');
    const run = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run', 10_000);
    expect(run.data).toMatchObject({ mode: 'assistant' });
    expect(world.log.filter((line) => line.startsWith('telegram.update-too-large')).length).toBe(1);
    await telegram.waitFor(() => telegram.to(78601).some((m) => m.text === tooLargeText('Example')));
    expect(telegram.to(78601).filter((m) => m.text === tooLargeText('Example')).length).toBe(1);
    expect((await board()).filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['after the big one']);
  }, 20_000);

  it('a message to send is claimed by a compare-and-set: one another process claimed meanwhile is not sent here', async () => {
    await paired(78701);
    const db = server().db;
    const real = db.prepare.bind(db);
    let claimed = false;
    const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      const statement = real(sql);
      if (!sql.startsWith('SELECT * FROM telegram_outbox WHERE sending = 0 AND due_at')) return statement;
      return new Proxy(statement, {
        get(target, prop) {
          if (prop === 'get') {
            return (...args: unknown[]) => {
              const row = (target.get as (...a: unknown[]) => { id: number; body: string } | undefined)(...args);
              // Another process claims it between this one's look and its claim.
              if (row?.body === 'claimed elsewhere' && !claimed) {
                claimed = true;
                real('UPDATE telegram_outbox SET sending = 1 WHERE id = ?').run(row.id);
              }
              return row;
            };
          }
          const value = Reflect.get(target, prop) as unknown;
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
    }) as typeof db.prepare);
    server().channels.runEnded(await world.records('alice'), { id: 'run_c1', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'claimed elsewhere', failure: null, via: 'telegram' });
    server().channels.runEnded(await world.records('alice'), { id: 'run_c2', conversation: 'assistant', routine: null, status: 'done', startedAt: null, error: null, internet: null, answer: 'sent here', failure: null, via: 'telegram' });
    await waitText(78701, 'sent here');
    spy.mockRestore();
    expect(claimed).toBe(true);
    expect(telegram.sent.filter((m) => m.text === 'claimed elsewhere')).toEqual([]);
  });

  it('a database error in the loops that take the inbox and send is logged and ends nothing; the next look goes on', async () => {
    await paired(78801);
    const db = server().db;
    const real = db.prepare.bind(db);
    const failOnce = new Set(['SELECT * FROM telegram_inbox WHERE user_id', 'SELECT * FROM telegram_outbox WHERE sending = 0 AND queued_at']);
    const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      for (const start of failOnce) {
        if (sql.startsWith(start)) {
          failOnce.delete(start);
          throw Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR' });
        }
      }
      return real(sql);
    }) as typeof db.prepare);
    telegram.text(78801, 'still here?');
    const run = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run')).data as Record<string, any>;
    await answerRun(run, 'Yes.');
    await waitText(78801, 'Yes.');
    spy.mockRestore();
    expect(failOnce.size).toBe(0);
    expect(world.log.some((line) => line.startsWith('telegram.drain-failed'))).toBe(true);
    expect(world.log.some((line) => line.startsWith('telegram.outbox-failed'))).toBe(true);
  });
});

describe('a chat can always leave', () => {
  it('a chat brought by a link to another account sends /unpair and is free: that account’s board says so, and its own code then pairs it', async () => {
    await ready('mallory');
    await world.runner('mallory');
    const bait = await pairing('mallory');
    telegram.text(80101, `/start ${bait.code.replace(/-/g, '')}`);
    const seen = await waitText(80101, 'paired with @mallory');
    expect(seen.text).toContain('If this is not your account, send /unpair.');
    const own = await pairing();
    telegram.text(80101, own.code);
    const refused = await waitText(80101, 'so that code was not used');
    expect(refused.text).toContain('If this is not your account, send /unpair');
    // From another chat, /unpair is a stranger's: nothing of the victim's chat changes.
    telegram.text(80102, '/unpair');
    await waitText(80102, STRANGER);
    expect((await channels('mallory')).telegram?.paired).toBe(true);
    telegram.text(80101, '/unpair');
    await waitText(80101, 'This chat is no longer paired with @mallory on Example');
    expect((await channels('mallory')).telegram?.paired).toBe(false);
    const malloryBoard = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'mallory' })).body.messages as ChatMessage[];
    expect(malloryBoard.filter((m) => m.notice === 'channel').map((m) => m.textSaid?.code)).toEqual(['channel.telegram.unpaired_by_chat']);
    expect(malloryBoard.some((m) => m.role === 'user')).toBe(false);
    // The person's own code, which the refusal left open, pairs the chat with their account.
    telegram.text(80101, own.code);
    await waitText(80101, 'paired with @alice');
    expect((await channels()).telegram?.paired).toBe(true);
  });

  it('a chat paired with an account the administrator suspended can still leave', async () => {
    await paired(80401);
    expect(runAdmin(['suspend', 'alice'], world.hub.config, { out: () => {}, err: () => {} })).toBe(0);
    telegram.text(80401, '/unpair');
    await waitText(80401, 'This chat is no longer paired with @alice');
    expect(server().channels.state(idFor('alice')).telegram?.paired).toBe(false);
    // Lifting the suspension brings nothing of the chat back.
    expect(runAdmin(['unsuspend', 'alice'], world.hub.config, { out: () => {}, err: () => {} })).toBe(0);
    expect(server().channels.state(idFor('alice')).telegram?.paired).toBe(false);
  });

  it('a paired chat whose code-shaped message finds its tries used up is told so', async () => {
    await paired(80201);
    for (let i = 0; i < 5; i++) telegram.text(80201, `WRNG-XYZA-BCD${'EFGHJ'[i]}`);
    telegram.text(80201, 'WRNG-XYZA-BCDK');
    await waitText(80201, 'this chat has sent too many codes in the last 10 minutes');
  });

  it('the sentence for an update too large finds its chat whatever the order of the chat’s fields', async () => {
    await paired(80301);
    telegram.raw({ message: { message_id: 9, from: { id: 80301, is_bot: false, first_name: 'Ann' }, chat: { type: 'private', first_name: 'Ann {"x":1} }', id: 80301 }, date: Math.floor(Date.now() / 1000), text: 'y'.repeat(9 * 1024 * 1024) } });
    telegram.text(80301, 'after the big one');
    await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run', 10_000);
    await telegram.waitFor(() => telegram.to(80301).some((m) => m.text === tooLargeText('Example')));
    expect(telegram.to(80301).filter((m) => m.text === tooLargeText('Example')).length).toBe(1);
  }, 20_000);
});

describe('what a page without a session may know of it', () => {
  it('the sign-in options say that the server has a Telegram bot and pages, never more of the bot; a server without them leaves each out', async () => {
    const options = async (on: World) => (await on.api('GET', '/api/signin/options')).body as Record<string, unknown>;
    const withBot = await options(world);
    expect(withBot.telegram).toBe(true);
    // The tests' hub has pages on.
    expect(withBot.pages).toBe(true);
    expect(JSON.stringify(withBot)).not.toContain(STAND_IN_BOT);
    const plain = await createWorld({ routineTickMs: 0, config: { pages: false } });
    try {
      const without = await options(plain);
      expect('telegram' in without).toBe(false);
      expect('pages' in without).toBe(false);
    } finally {
      await plain.close();
    }
  });
});
