// What the hub and the runner say to a person carries its code, and
// what is stored keeps it: a chat notice, a run's error and its note about the internet, the share
// log. After a restart of the hub they still read in the page's language. A code the hub cannot
// vouch for is left out, and the English text stays.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHub } from './test-hub.ts';

import type { ChatMessage, ChatResponse, PostMessageResponse } from '../src/shared/types.ts';
import { idFor, removeTempDirs, serverConfig, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

let world: World;
let runner: EventStream;

beforeEach(async () => {
  world = await createWorld({ triggerTimeoutMs: 400 });
  world.addUser('alice');
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  runner = await world.runner('alice');
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const chat = async (conversation: 'assistant' | 'builder') => (await world.api<ChatResponse>('GET', `/api/chat?conversation=${conversation}`, { as: 'alice' })).body;
const send = (text: string, conversation: 'assistant' | 'builder') =>
  world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation } });
const events = (run: string, list: unknown[]) => world.api('POST', `/api/workspace/runs/${run}/events`, { token: 'alice', body: { events: list } });
const triggered = (run: string) => waitFor(() => (runner.events.some((e) => e.event === 'trigger' && (e.data as { run?: string }).run === run) ? true : undefined));
const notices = (messages: ChatMessage[]) => messages.filter((m) => m.role === 'notice');

describe('what the runner says of a run', () => {
  it('reaches the chat with its codes, as notices and activity lines that keep them across a restart', async () => {
    const { body } = await send('What is on my list?', 'assistant');
    await triggered(body.run.id);
    const note = 'Claude Code cannot search without also opening pages; this run has no web access.';
    expect(
      (
        await events(body.run.id, [
          { type: 'start', internet: { asked: 'search', given: 'off', note }, noteSaid: { code: 'internet.reduced.search.off', values: { agent: 'Claude Code' } } },
          { type: 'activity', label: 'Reading widgets/todo/widget.json', labelSaid: { code: 'activity.reading', values: { what: 'widgets/todo/widget.json' } } },
          { type: 'activity', label: 'Running ls', labelSaid: { code: 'Not A Code' } },
        ])
      ).status,
    ).toBe(200);
    const during = await chat('assistant');
    expect(during.run?.activity).toEqual(['Reading widgets/todo/widget.json', 'Running ls']);
    // A code that is not one is left out; the line stays as it came.
    expect(during.run?.activitySaid).toEqual([{ code: 'activity.reading', values: { what: 'widgets/todo/widget.json' } }, null]);
    expect(during.run?.internet).toEqual({ asked: 'search', given: 'off', note, noteSaid: { code: 'internet.reduced.search.off', values: { agent: 'Claude Code' } } });

    const failure = { kind: 'crash', message: 'Claude Code exited with code 3', messageSaid: { code: 'run.cli_exit', values: { agent: 'Claude Code', code: '3' } } };
    expect((await events(body.run.id, [{ type: 'end', ok: false, text: 'Half an answer', error: failure, commit: null }])).status).toBe(200);
    const after = await chat('assistant');
    const [internet, failed] = notices(after.messages);
    expect(internet).toMatchObject({
      notice: 'internet',
      // The English text stays as it is.
      text: 'Claude Code cannot search without also opening pages; this run has no web access; this run had no internet.',
      textSaid: {
        code: 'chat.internet.less_note.off',
        values: { reason: { code: 'internet.reduced.search.off', values: { agent: 'Claude Code' } } },
      },
    });
    expect(failed).toMatchObject({ notice: 'failed', text: 'Claude Code exited with code 3', textSaid: failure.messageSaid });
    // The agent's own words carry no code.
    expect(after.messages.find((m) => m.role === 'agent')).not.toHaveProperty('textSaid');

    // Kept in the account's file: a new hub on the same data reads them with their codes.
    await world.close();
    const again = createHub(serverConfig(world.dataDir), { routineTickMs: 0 });
    try {
      const stored = await again.context.server!.chat.state(idFor('alice'), 'assistant');
      expect(notices(stored.messages).map((m) => m.textSaid)).toEqual([internet!.textSaid, failure.messageSaid]);
    } finally {
      await again.close();
    }
    world = await createWorld();
  });

  it('says what the hub itself says with its codes: a command, a stop, a run the workspace never answered', async () => {
    const help = await send('/help', 'builder');
    expect(help.status).toBe(200);
    const model = await send('/model', 'assistant');
    const answers = [...notices((await chat('builder')).messages), ...notices((await chat('assistant')).messages)];
    expect(answers.map((m) => m.textSaid?.code)).toEqual(['chat.help', 'sentences']);
    expect(answers[1]!.textSaid?.values).toEqual({ a: { code: 'chat.model.uses_default.assistant', values: { model: 'opus' } }, b: { code: 'chat.model.choices', values: { choices: 'opus, sonnet, haiku, fable' } } });
    expect(model.status).toBe(200);

    // A run the runner refuses with a sentence of its own: the notice carries the runner's code.
    const { body } = await send('Build it', 'builder');
    const trigger = (await waitFor(() => runner.events.find((e) => e.event === 'trigger' && (e.data as { run?: string }).run === body.run.id)))!.data as { id: string };
    const refused = { ok: false, message: 'The workspace is restarting; the run did not start.', messageSaid: { code: 'run.restarting' } };
    expect((await world.request('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'alice', body: refused })).status).toBe(200);
    const failed = await waitFor(async () => notices((await chat('builder')).messages).find((m) => m.notice === 'failed'));
    expect(failed).toMatchObject({ text: refused.message, textSaid: { code: 'run.restarting' } });
  });
});

describe('the share log', () => {
  it('keeps the code of each change across a restart', async () => {
    const upload = await world.api('PUT', '/api/workspace/snapshot/published', {
      token: 'alice',
      body: { commit: null, files: { 'board.json': '{"version":1,"title":"B","pinned":[]}', 'widgets/todo/index.html': '<p>todo</p>', 'widgets/todo/widget.json': '{"version":1,"title":"Todo","size":{"w":2,"h":2},"dataVersion":1}' } },
    });
    expect(upload.status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'edit' } })).status).toBe(200);
    const log = (await world.api('GET', '/api/shares/log', { as: 'alice' })).body;
    expect(log[0]).toMatchObject({ change: 'Shared with everyone on this server, who can tick and add', changeSaid: { code: 'share.instance_shared_edit' } });
    await world.close();
    const again = createHub(serverConfig(world.dataDir), { routineTickMs: 0 });
    try {
      expect(again.context.server!.sharing.log(idFor('alice'))[0]).toMatchObject({ changeSaid: { code: 'share.instance_shared_edit' } });
    } finally {
      await again.close();
    }
    world = await createWorld();
  });
});

describe('the person’s language', () => {
  const runTrigger = (run: string) =>
    waitFor(() => runner.events.find((e) => e.event === 'trigger' && (e.data as { run?: string }).run === run)?.data as Record<string, unknown> | undefined);

  it('goes with every run once the person chose one, and is left out while they have not', async () => {
    const before = (await send('Build it', 'builder')).body;
    expect(await runTrigger(before.run.id)).not.toHaveProperty('language');
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } })).status).toBe(200);
    const ask = (await send('Was steht heute an?', 'assistant')).body;
    expect(await runTrigger(ask.run.id)).toMatchObject({ mode: 'assistant', language: 'de' });
    const created = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morgens', prompt: 'Schau nach.', schedule: { kind: 'daily', times: ['07:00'] } } });
    const started = await world.api('POST', `/api/routines/${created.body.id}/run`, { as: 'alice' });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    expect(await runTrigger(started.body.run.id)).toMatchObject({ origin: 'routine', language: 'de' });
  });
});
