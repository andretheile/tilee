// Whose notes an assistant or routine run uses: the trigger names them, the runner checks every key
// before it is part of a path, tells the agent its folder in one line and in BOARD_NOTES, has them
// opened for the run and closed after it, however it ended. End to end: mock hub, runner, the
// stand-in CLI. That the kernel then refuses the others is in containers.test.ts, and how the
// folders are put in order in memory-folder.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ASSISTANT_PREAMBLE, notesLine, notesOfTrigger } from '../src/chat.ts';
import { plainExec, type Exec } from '../src/exec.ts';
import { BOARD_NOTES, notesFolder, type RunNotes } from '../src/repo-files.ts';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, tmpDir, until } from './helpers.ts';
import { MockHub, type ChatRun } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

describe('the notes a trigger names', () => {
  it('are taken as they are when every key is one of a tile or folder', () => {
    expect(notesOfTrigger({ own: null, read: 'all' })).toEqual(BOARD_NOTES);
    expect(notesOfTrigger({ own: 'coach', read: [] })).toEqual({ own: 'coach', read: [] });
    expect(notesOfTrigger({ own: 'health', read: ['coach', 'sleep'], more: 1 })).toEqual({ own: 'health', read: ['coach', 'sleep'] });
    expect(notesOfTrigger({ own: null, read: 'all', make: ['coach'] })).toEqual({ own: null, read: 'all', make: ['coach'] });
    // A hub from before names none.
    expect(notesOfTrigger(undefined)).toBeNull();
  });

  it('are refused with anything else, so that no path is made of it', () => {
    for (const own of ['../board', 'a/b', '..', '.', '', 'Coach', 'coach\n', ' coach', 'a'.repeat(41), 7, {}, ['coach'], undefined]) {
      expect(notesOfTrigger({ own, read: [] }), JSON.stringify(own)).toMatch(/^"notes" names no tile or folder/);
      expect(notesOfTrigger({ own: 'coach', read: ['ok', own] }), JSON.stringify(own)).toBe('"notes" needs "read": "all" or the names of tiles');
    }
    for (const make of [null, 'coach', ['..'], Array(5000).fill('coach')]) expect(notesOfTrigger({ own: null, read: 'all', make })).toBe('"notes" has a "make" that is no list of tiles and folders');
    for (const read of [undefined, null, 'ALL', 'coach', {}, Array(5000).fill('coach')]) expect(typeof notesOfTrigger({ own: 'coach', read }), JSON.stringify(read)?.slice(0, 40)).toBe('string');
    for (const value of [null, 'coach', 7, []]) expect(typeof notesOfTrigger(value), JSON.stringify(value)).toBe('string');
  });
});

describe('the line about the notes', () => {
  it('names the exact folder of a tile\'s, a folder\'s and the board\'s chat, and what else is open', () => {
    expect(notesLine({ own: 'coach', read: [] })).toBe(
      "Your notes for this conversation are in memory/tiles/coach/ and nowhere else. Other notes are closed to you. When the user misses something you should know, say that they can ask the board's chat to pass it on.",
    );
    expect(notesLine({ own: 'health', read: ['health', 'coach', 'sleep'] })).toBe(
      "Your notes for this conversation are in memory/tiles/health/ and nowhere else. You may read the notes of this folder's tiles too, where there are any: memory/tiles/coach/, memory/tiles/sleep/. Other notes are closed to you. When the user misses something you should know, say that they can ask the board's chat to pass it on.",
    );
    expect(notesLine(BOARD_NOTES)).toBe(
      "Your notes for this conversation are in memory/board/ and nowhere else. You may read the notes of the tiles' chats too, each in memory/tiles/<tile>/ by its name; write there only when the user asks you to.",
    );
  });
});

describe('a run and its notes', () => {
  async function setup() {
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const ws = agentWorkspace();
    signIn(ws.home, 'claude');
    const asked: Array<RunNotes | 'closed'> = [];
    const exec: Exec = {
      ...plainExec(tmpDir('home-')),
      keepMemory: async (_repo, notes) => {
        asked.push(notes);
        return { aside: null, restored: null, made: false, mode: false, others: [], moved: 0, stuck: [] };
      },
    };
    const { log } = await startAgentRunner(ws, hub, token, cleanups, { exec });
    const user = hub.user('ann');
    await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
    const cookie = hub.createSession('ann');
    expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
    // The runner's start closes them all.
    expect(asked.splice(0)).toEqual(['closed']);
    return { hub, ws, log, user, cookie, asked };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  async function start(s: Setup, text: string, conversation: 'assistant' | 'builder' = 'assistant'): Promise<ChatRun> {
    const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
    expect(res.status, JSON.stringify(res.json)).toBe(202);
    return s.user.chat.runs.get(res.json.run.id)!;
  }
  const ended = (s: Setup, run: ChatRun) => s.hub.waitFor(() => run.endedAt, 30_000, `run ${run.id}`);
  const envOf = (s: Setup, run: ChatRun) => JSON.parse(fs.readFileSync(path.join(s.ws.home, '.fake-agents', `env-${run.id}.json`), 'utf8')) as Record<string, string>;
  const prompts = (s: Setup): string[] => {
    const dir = path.join(s.ws.home, '.fake-agents', 'sessions');
    return fs.readdirSync(dir).flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).prompts as string[]);
  };

  it('is told its folder after the preamble and in BOARD_NOTES, has it opened, and closed when it has ended; a builder run has none', async () => {
    const s = await setup();
    const coach: RunNotes = { own: 'coach', read: [] };
    s.user.notes = coach;
    const run = await start(s, 'My knee hurts [fake:env]');
    await ended(s, run);
    expect(run.status).toBe('done');
    expect(prompts(s)).toEqual([`${ASSISTANT_PREAMBLE}\n${notesLine(coach)}\n\nMy knee hurts [fake:env]`]);
    expect(envOf(s, run).BOARD_NOTES).toBe(path.join(s.ws.dir, notesFolder('coach')));
    expect(s.asked.splice(0)).toEqual([coach, 'closed']);
    // A message sent as it is gets no line; the variable names the folder all the same.
    const raw = await start(s, '/context [fake:env]');
    await ended(s, raw);
    expect(prompts(s)).toContain('/context [fake:env]');
    expect(envOf(s, raw).BOARD_NOTES).toBe(path.join(s.ws.dir, 'memory/tiles/coach'));
    expect(s.asked.splice(0)).toEqual([coach, 'closed']);
    const builder = await start(s, 'Build [fake:env]', 'builder');
    await ended(s, builder);
    expect(envOf(s, builder).BOARD_NOTES).toBeUndefined();
    expect(prompts(s).filter((p) => p.includes('Build') && p.includes('memory/'))).toEqual([]);
    expect(s.asked).toEqual([]);
  }, 60_000);

  it('closes them after a run that was stopped and one that failed', async () => {
    const s = await setup();
    s.user.notes = { own: 'coach', read: [] };
    const stopped = await start(s, 'Wait [fake:mark going] [fake:wait-for never]');
    await until(() => fs.existsSync(path.join(s.ws.home, '.fake-agents', 'going')), 15_000, 'the run');
    expect(s.asked).toEqual([s.user.notes]);
    expect((await call(s.hub, s.cookie, 'POST', `/api/chat/runs/${stopped.id}/cancel`)).status).toBeLessThan(300);
    await ended(s, stopped);
    expect(stopped.status).toBe('cancelled');
    expect(s.asked.splice(0)).toEqual([s.user.notes, 'closed']);
    const failed = await start(s, 'Break [fake:crash]');
    await ended(s, failed);
    expect(failed.status).toBe('failed');
    expect(s.asked[0]).toEqual(s.user.notes);
    expect(s.asked.at(-1)).toBe('closed');
  }, 60_000);

  it('does not start with a key that is none', async () => {
    const s = await setup();
    s.user.notes = { own: '../../.git', read: [] };
    const run = await start(s, 'Look [fake:mark started]');
    await ended(s, run);
    expect(run.status).toBe('failed');
    expect(run.error?.message).toContain('"notes" names no tile or folder');
    expect(fs.existsSync(path.join(s.ws.home, '.fake-agents', 'started'))).toBe(false);
    expect(s.asked).toEqual([]);
  }, 60_000);

  it('without the field (a hub from before) uses the board\'s with every set open, as before, and the log says so once', async () => {
    const s = await setup();
    s.user.notes = undefined;
    for (const text of ['One', 'Two']) await ended(s, await start(s, text));
    expect(s.asked).toEqual([BOARD_NOTES, 'closed', BOARD_NOTES, 'closed']);
    expect(prompts(s)[0]).toBe(`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n\nOne`);
    expect(s.log.events.filter((e) => e.event === 'run.notes-unnamed')).toHaveLength(1);
  }, 60_000);
});
