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
import { NotesLook } from '../src/notes-look.ts';
import { BOARD_NOTES, notesFolder, RepoFiles, type RunNotes } from '../src/repo-files.ts';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, TEMPLATE_DIR, tmpDir, until, write } from './helpers.ts';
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
    expect(notesOfTrigger({ own: null, read: 'all', look: true })).toEqual({ own: null, read: 'all', look: true });
    expect(notesOfTrigger({ own: null, read: 'all', look: false })).toEqual(BOARD_NOTES);
    // A hub from before names none.
    expect(notesOfTrigger(undefined)).toBeNull();
  });

  it('are refused with anything else, so that no path is made of it', () => {
    for (const own of ['../board', 'a/b', '..', '.', '', 'Coach', 'coach\n', ' coach', 'a'.repeat(41), 7, {}, ['coach'], undefined]) {
      expect(notesOfTrigger({ own, read: [] }), JSON.stringify(own)).toMatch(/^"notes" names no tile or folder/);
      expect(notesOfTrigger({ own: 'coach', read: ['ok', own] }), JSON.stringify(own)).toBe('"notes" needs "read": "all" or the names of tiles');
    }
    for (const make of [null, 'coach', ['..'], Array(5000).fill('coach')]) expect(notesOfTrigger({ own: null, read: 'all', make })).toBe('"notes" has a "make" that is no list of tiles and folders');
    for (const look of [null, 'true', 1]) expect(notesOfTrigger({ own: null, read: 'all', look })).toBe('"notes" has a "look" that is not true or false');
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
    expect(notesLine({ ...BOARD_NOTES, look: true })).toBe(
      "Your notes are in memory/board/, those of the tiles' chats each in memory/tiles/<tile>/ by its name. This run only looks through them: it changes, adds and deletes none, and what it changes all the same is put back. What the user should decide you suggest with bin/board notes clash, over and same.",
    );
  });
});

describe('what a run that only looks through the notes changes', () => {
  const setup = (files: Record<string, string>) => {
    const dir = tmpDir('look-');
    for (const [rel, text] of Object.entries(files)) write(dir, `memory/${rel}`, text);
    const stateFile = path.join(tmpDir('state-'), 'notes-look.json');
    const at = (rel: string) => path.join(dir, 'memory', rel);
    return { look: () => new NotesLook({ files: new RepoFiles({ root: dir }), stateFile }), stateFile, at, read: (rel: string) => fs.readFileSync(at(rel), 'utf8') };
  };
  const FILES = { 'board/emil.md': 'Emil', 'board/people/nora.md': 'Nora', 'tiles/coach/knee.md': 'Knee', 'tiles/savings/boat.md': 'Boat' };

  it('is put back, also after the runner started again; a new page stays, and nothing else is touched', async () => {
    const s = setup(FILES);
    await s.look().keep();
    fs.writeFileSync(s.at('board/emil.md'), 'Somebody');
    fs.rmSync(s.at('board/people'), { recursive: true });
    fs.renameSync(s.at('tiles/coach/knee.md'), s.at('tiles/coach/leg.md'));
    write(s.at('board'), '.check.json', '{"marks":[]}');
    const boat = fs.statSync(s.at('tiles/savings/boat.md')).ino;
    expect(await s.look().putBack()).toEqual(['memory/board/', 'memory/tiles/coach/']);
    for (const [rel, text] of Object.entries(FILES)) expect(s.read(rel)).toBe(text);
    expect([s.read('tiles/coach/leg.md'), s.read('board/.check.json')]).toEqual(['Knee', '{"marks":[]}']);
    expect(fs.statSync(s.at('tiles/savings/boat.md')).ino).toBe(boat);
    // Once: what their owner changes afterwards is theirs.
    expect(fs.existsSync(s.stateFile)).toBe(false);
    fs.rmSync(s.at('board/emil.md'));
    expect(await s.look().putBack()).toEqual([]);
    expect(fs.existsSync(s.at('board/emil.md'))).toBe(false);
  });

  it('comes back beside what took its name', async () => {
    const s = setup(FILES);
    await s.look().keep();
    fs.rmSync(s.at('board/people/nora.md'));
    write(s.at('board'), 'people/nora.md/x.md', 'a folder by its name');
    expect(await s.look().putBack()).toEqual(['memory/board/']);
    expect([s.read('board/nora-put-back.md'), s.read('board/people/nora.md/x.md')]).toEqual(['Nora', 'a folder by its name']);
  });

  it('comes back under a name that is free: two pages of one name, a page that has the name already, a name as long as one may be', async () => {
    const long = 'ä'.repeat(126);
    const s = setup({ 'board/a/index.md': 'A', 'board/b/index.md': 'B', 'board/c.md': 'C', 'board/c-put-back.md': 'Mine', [`board/${long}.md`]: 'Long', 'board/d.txt': 'D' });
    await s.look().keep();
    for (const folder of ['a', 'b']) {
      fs.rmSync(s.at(`board/${folder}`), { recursive: true });
      fs.writeFileSync(s.at(`board/${folder}`), 'a file by its name');
    }
    for (const name of ['c.md', `${long}.md`, 'd.txt']) {
      fs.rmSync(s.at(`board/${name}`));
      fs.mkdirSync(s.at(`board/${name}`));
    }
    fs.mkdirSync(s.at('board/d-put-back.txt'));
    expect(await s.look().putBack()).toEqual(['memory/board/']);
    const back = Object.fromEntries(fs.readdirSync(s.at('board')).filter((name) => name.includes('-put-back') && fs.statSync(s.at(`board/${name}`)).isFile()).map((name) => [name, s.read(`board/${name}`)]));
    expect(back).toEqual({ 'index-put-back.md': 'A', 'index-put-back-2.md': 'B', 'c-put-back.md': 'Mine', 'c-put-back-2.md': 'C', 'd-put-back-2.txt': 'D', [`${'ä'.repeat(121)}-put-back.md`]: 'Long' });
    // The state is gone, so that the next run starts; and what was put back once is not put back again.
    expect(fs.existsSync(s.stateFile)).toBe(false);
  });

  it('does not take the name of another page that is still to come back', async () => {
    const s = setup({ 'board/a/nora.md': 'Nora', 'board/nora-put-back.md': 'Mine' });
    await s.look().keep();
    fs.rmSync(s.at('board/nora-put-back.md'));
    fs.rmSync(s.at('board/a'), { recursive: true });
    fs.writeFileSync(s.at('board/a'), 'a file by its name');
    expect(await s.look().putBack()).toEqual(['memory/board/']);
    expect([s.read('board/nora-put-back.md'), s.read('board/nora-put-back-2.md')]).toEqual(['Mine', 'Nora']);
  });

  it('is not put back twice by a runner that stopped before it had them all; a file of the runner\'s that is none is let be', async () => {
    const s = setup({ 'board/a/index.md': 'A', 'board/b/index.md': 'B' });
    await s.look().keep();
    const state = fs.readFileSync(s.stateFile);
    for (const folder of ['a', 'b']) {
      fs.rmSync(s.at(`board/${folder}`), { recursive: true });
      fs.writeFileSync(s.at(`board/${folder}`), 'a file by its name');
    }
    for (let i = 0; i < 2; i += 1) {
      fs.writeFileSync(s.stateFile, state);
      await s.look().putBack();
      expect(fs.readdirSync(s.at('board')).sort()).toEqual(['a', 'b', 'index-put-back-2.md', 'index-put-back.md']);
    }
    fs.writeFileSync(s.stateFile, '{"memory');
    expect(await s.look().putBack()).toEqual([]);
    // No notes yet.
    const none = setup({});
    await none.look().keep();
    expect(await none.look().putBack()).toEqual([]);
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
  const endOf = (s: Setup, run: ChatRun) => s.user.chat.events.get(run.id)!.find((e) => e.type === 'end') as { text: string; reverted?: string[] };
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

  it('that only looks through them is told so, and what it changes is put back before they are closed', async () => {
    const s = await setup();
    const look: RunNotes = { own: null, read: 'all', look: true };
    s.user.notes = look;
    const pageOf = (page: string) => `---\ntitle: ${page}\nkind: topic\n---\nOf ${page}\n`;
    const pages = ['board/emil.md', 'board/nora.md', 'tiles/coach/knee.md'];
    for (const page of pages) write(s.ws.dir, `memory/${page}`, pageOf(page));
    fs.mkdirSync(path.join(s.ws.dir, 'bin'), { recursive: true });
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(s.ws.dir, 'bin', 'board'));
    fs.chmodSync(path.join(s.ws.dir, 'bin', 'board'), 0o755);
    write(s.ws.dir, 'tidy.sh', 'rm memory/board/nora.md\nbin/board notes over emil "He has moved out"\nbin/board notes add emil "Has moved out." --from you\necho "look=$BOARD_NOTES_LOOK"\n');
    const run = await start(s, 'Tidy [fake:run tidy.sh] [fake:shell-edit memory/tiles/coach/knee.md] [fake:shell-edit memory/board/new.md]');
    await ended(s, run);
    expect(run.status).toBe('done');
    expect(s.asked.splice(0)).toEqual([look, 'closed']);
    const answer = endOf(s, run);
    expect(answer.text).toContain('look=1');
    expect(answer.text).toContain('This run only looks through the notes and changes none');
    // Its person reads which notes were put back; no page is named, and the log has only the number.
    expect(answer.reverted).toEqual(['memory/board/', 'memory/tiles/coach/']);
    expect(s.log.events.find((e) => e.event === 'run.notes-put-back')).toMatchObject({ fields: { run: run.id, sets: 2 } });
    const read = (rel: string) => fs.readFileSync(path.join(s.ws.dir, 'memory', rel), 'utf8');
    expect(pages.map(read)).toEqual(pages.map(pageOf));
    expect(read('board/new.md')).toContain('written by');
    expect(JSON.parse(read('board/.check.json')).marks).toMatchObject([{ why: 'over', of: [{ page: 'emil' }], says: 'He has moved out', kept: false }]);
    // Any other run changes them as ever.
    s.user.notes = { own: null, read: 'all' };
    const next = await start(s, 'Note it [fake:shell-edit memory/board/emil.md]');
    await ended(s, next);
    expect(read('board/emil.md')).toContain('written by');
    expect(endOf(s, next)).not.toHaveProperty('reverted');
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
