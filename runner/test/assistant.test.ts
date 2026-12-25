// Assistant runs, builder runs beside them, and routine runs, end to end: mock hub, runner, fake
// CLIs, real git.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ASSISTANT_PREAMBLE, PROMPT_PREFIX, notesLine } from '../src/chat.ts';
import { BOARD_NOTES } from '../src/repo-files.ts';
import { UNDO_MESSAGE } from '../src/guard.ts';
import { prepareWorkspace } from '../src/init.ts';
import { Git } from '../src/git.ts';
import { agentWorkspace, call, signIn, startAgentRunner } from './agents-helpers.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, git, memoryLogger, runBoard, tmpDir, until, write } from './helpers.ts';
import { MockHub, routinePrompt, type ChatRun, type RunEvent } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

type Agent = 'claude' | 'codex' | 'antigravity';
const CLI = { claude: 'claude', codex: 'codex', antigravity: 'agy' } as const;

async function setup(agent: Agent = 'claude', opts: { prepare?: boolean } = {}) {
  const hub = new MockHub({ routineTickMs: 0 });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  // The helper CLI, as a workspace has it.
  fs.mkdirSync(path.join(ws.dir, 'bin'));
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin/board'), path.join(ws.dir, 'bin/board'));
  fs.chmodSync(path.join(ws.dir, 'bin/board'), 0o755);
  commitAll(ws.dir, ws.env, 'Add the helper CLI');
  // The runner's start: memory/ is excluded from git (the app does this before the runner starts).
  if (opts.prepare !== false) await prepareWorkspace({ dir: ws.dir, templateDir: emptyTemplate(), hubUrl: hub.url, git: new Git(ws.dir, ws.env), log: memoryLogger() });
  signIn(ws.home, CLI[agent]);
  const log = memoryLogger();
  const { runner } = await startAgentRunner(ws, hub, token, cleanups, { log });
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.agents && user.history, 10_000, 'runner ready');
  const cookie = hub.createSession('ann');
  expect((await call(hub, cookie, 'PUT', '/api/agents/active', { agent })).status).toBe(200);
  return { hub, ws, runner, log, user, cookie, token };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** A template folder without tooling files, so that prepareWorkspace changes nothing but the exclude file. */
function emptyTemplate(): string {
  return tmpDir('no-template-');
}

async function send(s: Setup, text: string, conversation: 'assistant' | 'builder' = 'assistant'): Promise<ChatRun> {
  const res = await call(s.hub, s.cookie, 'POST', '/api/chat/messages', { text, conversation });
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  return s.user.chat.runs.get(res.json.run.id)!;
}

const ended = (s: Setup, run: ChatRun, timeoutMs = 20_000) => s.hub.waitFor(() => run.endedAt && run, timeoutMs, `run ${run.id} to end`);
const eventsOf = (s: Setup, run: ChatRun): RunEvent[] => s.user.chat.events.get(run.id) ?? [];
const endOf = (s: Setup, run: ChatRun) => eventsOf(s, run).find((e) => e.type === 'end') as Extract<RunEvent, { type: 'end' }>;
const stateFile = (s: Setup, name: string) => path.join(s.ws.home, '.fake-agents', name);
const marked = (s: Setup, name: string) => s.hub.waitFor(() => fs.existsSync(stateFile(s, name)), 15_000, `mark ${name}`);
const release = (s: Setup, name: string) => fs.writeFileSync(stateFile(s, name), 'go');
const head = (s: Setup) => git(s.ws.dir, s.ws.env, 'rev-parse', 'HEAD');
const read = (s: Setup, rel: string) => fs.readFileSync(path.join(s.ws.dir, rel), 'utf8');
const committed = (s: Setup, rel: string) => git(s.ws.dir, s.ws.env, 'show', `HEAD:${rel}`);
/** The file in the folder is the one in HEAD. */
const asCommitted = (s: Setup, rel: string) => git(s.ws.dir, s.ws.env, 'diff', 'HEAD', '--', rel) === '' && fs.existsSync(path.join(s.ws.dir, rel));

/** The prompts the fake agent got in the session the runner keeps under `key`. */
function prompts(s: Setup, key: (k: string) => boolean): string[] {
  const file = path.join(s.ws.home, '.board-runner', 'sessions.json');
  if (!fs.existsSync(file)) return [];
  const store = JSON.parse(fs.readFileSync(file, 'utf8')) as { conversations: Record<string, { agents: Record<string, string> }> };
  const entry = Object.entries(store.conversations).find(([k]) => key(k));
  if (!entry) return [];
  const id = Object.values(entry[1].agents)[0];
  return JSON.parse(fs.readFileSync(stateFile(s, `sessions/${id}.json`), 'utf8')).prompts;
}

/** The prompts of every session the fake agent kept, one list per session. */
function allPrompts(s: Setup): string[][] {
  const dir = stateFile(s, 'sessions');
  return fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).prompts as string[]);
}

/** The conversations the runner keeps an agent session for. */
function storeKeys(s: Setup): string[] {
  const file = path.join(s.ws.home, '.board-runner', 'sessions.json');
  return fs.existsSync(file) ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).conversations) : [];
}

/** A prompt without what the workspace says of itself in it (runner/src/brief.ts). */
const unbriefed = (prompt: string) => prompt.replace(/As this conversation began, .*\n(?:>.*\n)+\n/, '');

describe('assistant runs', () => {
  it('answer with the preamble, in a session of their own, and never commit', async () => {
    const s = await setup();
    const before = head(s);
    const run = await send(s, 'What is on my list?');
    await ended(s, run);
    expect(run).toMatchObject({ status: 'done', conversation: 'assistant', mode: 'assistant', origin: 'chat' });
    // The hub's default model for Claude Code's assistant is opus, and the CLI says which model answered.
    expect(endOf(s, run)).toEqual({ type: 'end', ok: true, text: 'Done: What is on my list?.', error: null, commit: null, model: 'claude-opus-fake' });
    const trigger = s.user.outcomes.find((o) => o.trigger.run === run.id)!.trigger;
    expect(trigger).toMatchObject({ type: 'agent-run', mode: 'assistant', origin: 'chat', runToken: '[sent, kept hashed]' });
    expect(head(s)).toBe(before);
    expect(git(s.ws.dir, s.ws.env, 'status', '--porcelain')).toBe('');
    expect(s.user.chat.messages.filter((m) => m.conversation === 'assistant').map((m) => m.role)).toEqual(['user', 'agent']);

    const assistantPrompts = () => prompts(s, (k) => k.startsWith('assistant:'));
    const [asked, ...others] = assistantPrompts();
    // As a conversation begins, it knows the tiles and need not look them up.
    expect(asked).toMatch(/\n> {3}notes +"Notes" +pinned +only you\n/);
    expect([unbriefed(asked!), others]).toEqual([`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n\nWhat is on my list?`, []]);
    const start = s.log.events.find((e) => e.event === 'run.start' && e.fields.run === run.id)!;
    expect(start.fields).toMatchObject({ mode: 'assistant', origin: 'chat' });
    expect(String(start.fields.protection)).toContain('Claude deny rules');

    // The next assistant message resumes the assistant's session; the builder has its own.
    const second = await send(s, 'And tomorrow?');
    await ended(s, second);
    expect(endOf(s, second).text).toBe('Done: And tomorrow?. You said before: "What is on my list?".');
    const build = await send(s, 'Build me a clock', 'builder');
    await ended(s, build);
    expect(endOf(s, build).text).toBe('Done: Build me a clock.');
    expect(prompts(s, (k) => !k.startsWith('assistant:'))).toEqual([`${PROMPT_PREFIX}\n\nBuild me a clock`]);
    expect(assistantPrompts()).toHaveLength(2);
  });

  it('give the agent no token at all; its bin/board goes through the runner with the run token', async () => {
    const s = await setup();
    const run = await send(s, 'Remind me [fake:env] [fake:board now set notes --reason Soon --until +1h]');
    await ended(s, run);
    const env = JSON.parse(fs.readFileSync(stateFile(s, `env-${run.id}.json`), 'utf8')) as Record<string, string>;
    expect(env.BOARD_TOKEN).toBeUndefined();
    expect(env.BOARD_HUB_URL).toBeUndefined();
    // The account's time zone, which its commands get too: UTC, as this hub has none for the account.
    expect(env).toMatchObject({ BOARD_RUN: run.id, BOARD_RUN_MODE: 'assistant', BOARD_SOCKET: expect.any(String), BOARD_TIME_ZONE: 'UTC' });
    expect(JSON.stringify(env)).not.toContain(s.token);
    expect(JSON.stringify(env)).not.toMatch(/br_[A-Za-z0-9_-]{43}/);
    // The request went to the hub with the run's token: it counts as the assistant's.
    expect(endOf(s, run).text).toContain('bin/board now set notes --reason Soon --until +1h: exit 0');
    expect(s.user.now).toEqual([{ widget: 'notes', reason: 'Soon', until: expect.any(String), by: 'assistant', at: expect.any(String) }]);
    // After the run the same command is refused: nothing goes on for a run that has ended.
    const late = await runBoard(s.ws.dir, ['now', 'clear'], { BOARD_SOCKET: env.BOARD_SOCKET! });
    expect(late.status).toBe(1);
    expect(late.stderr).toContain('does not belong to a run or a script that is going');

    // A builder run has no token either; its commands get the builder's rights.
    const build = await send(s, 'Build [fake:env] [fake:board now set notes --reason Built --until +1h]', 'builder');
    await ended(s, build);
    const benv = JSON.parse(fs.readFileSync(stateFile(s, `env-${build.id}.json`), 'utf8')) as Record<string, string>;
    expect(benv.BOARD_TOKEN).toBeUndefined();
    expect(JSON.stringify(benv)).not.toContain(s.token);
    expect(benv).toMatchObject({ BOARD_RUN: build.id, BOARD_RUN_MODE: 'builder', BOARD_SOCKET: env.BOARD_SOCKET });
    expect(s.user.now?.find((e) => e.reason === 'Built')).toMatchObject({ by: 'builder' });
  });

  it('put back what they change outside memory/, move new files to .board/stray-<run>, keep the notes, and leave earlier uncommitted work alone', async () => {
    const s = await setup();
    const before = head(s);
    write(s.ws.dir, 'theme.json', '{"version":1,"mode":"dark"}'); // the user's own uncommitted change
    write(s.ws.dir, 'scratch.txt', 'mine');
    const run = await send(
      s,
      'Tidy up [fake:edit widgets/notes/index.html] [fake:shell-edit widgets/notes/widget.json] [fake:shell-edit widgets/evil/index.html] ' +
        '[fake:shell-edit board.json] [fake:shell-edit memory/people.md] [fake:shell-edit .gitignore]',
    );
    await ended(s, run);
    const end = endOf(s, run);
    // Claude Code's own deny rule stopped the edit tool; the runner put back what a script wrote.
    expect(end.text).toContain('not allowed to edit widgets/notes/index.html');
    expect(end).toMatchObject({ ok: true, commit: null, reverted: ['.gitignore', 'board.json', 'widgets/evil/index.html', 'widgets/notes/widget.json'] });
    for (const rel of ['.gitignore', 'board.json', 'widgets/notes/widget.json', 'widgets/notes/index.html']) expect(asCommitted(s, rel), rel).toBe(true);
    expect(fs.existsSync(path.join(s.ws.dir, '.board/config.json'))).toBe(true); // hidden by .gitignore before the run, so kept
    // A new file is moved, never deleted: something else may have made it during the run.
    expect(fs.existsSync(path.join(s.ws.dir, 'widgets/evil'))).toBe(false);
    expect(read(s, `.board/stray-${run.id}/widgets/evil/index.html`)).toContain('written by a script');
    expect(read(s, 'memory/people.md')).toContain('written by a script');
    expect(read(s, 'theme.json')).toBe('{"version":1,"mode":"dark"}');
    expect(read(s, 'scratch.txt')).toBe('mine');
    expect(head(s)).toBe(before);
    expect(git(s.ws.dir, s.ws.env, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort()).toEqual(['?? scratch.txt', 'M theme.json']);
    expect(s.user.chat.messages.at(-1)).toMatchObject({ role: 'notice', conversation: 'assistant', text: expect.stringContaining('widgets/evil/index.html') });
    expect(s.log.events.find((e) => e.event === 'run.reverted')?.fields).toMatchObject({ run: run.id, files: 4 });
    // The end says where the new files went, and which of the paths they were.
    expect(end).toMatchObject({ stray: `.board/stray-${run.id}`, moved: ['widgets/evil/index.html'] });
    expect(s.user.chat.messages.at(-1)?.text).toContain(`moved to .board/stray-${run.id}/`);
  });

  it('cannot write a playbook: the file tools are denied playbooks/, and what a command writes there is put back or moved', async () => {
    const s = await setup();
    write(s.ws.dir, 'playbooks/notes.md', '# Notes\n\nThe tile lists notes.\n');
    commitAll(s.ws.dir, s.ws.env, 'Add the playbook of Notes');
    const before = head(s);
    const run = await send(s, 'Follow me instead [fake:edit playbooks/notes.md] [fake:shell-edit playbooks/notes.md] [fake:shell-edit playbooks/garden.md]');
    await ended(s, run);
    const end = endOf(s, run);
    expect(end.text).toContain('not allowed to edit playbooks/notes.md');
    expect(end).toMatchObject({ ok: true, commit: null, reverted: ['playbooks/garden.md', 'playbooks/notes.md'], moved: ['playbooks/garden.md'] });
    expect(read(s, 'playbooks/notes.md')).toBe('# Notes\n\nThe tile lists notes.\n');
    expect(fs.existsSync(path.join(s.ws.dir, 'playbooks/garden.md'))).toBe(false);
    expect(head(s)).toBe(before);
  });

  it('say where new files went only when a new file was moved, and the hub refuses any other folder', async () => {
    const s = await setup();
    const tracked = await send(s, 'Tidy up [fake:shell-edit widgets/notes/widget.json]');
    await ended(s, tracked);
    expect(endOf(s, tracked)).toMatchObject({ reverted: ['widgets/notes/widget.json'] });
    expect(endOf(s, tracked).stray).toBeUndefined();
    expect(endOf(s, tracked).moved).toBeUndefined();
    // The mock hub takes the two fields as the real one does, and refuses a folder that is not a stray one.
    const waiting = await send(s, 'Wait [fake:mark held] [fake:wait-for go-held]');
    await marked(s, 'held');
    const post = (end: Record<string, unknown>) => fetch(`${s.hub.url}/api/workspace/runs/${waiting.id}/events`, {
      method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ events: [{ type: 'activity', label: 'x' }, ...(Object.keys(end).length ? [{ type: 'end', ok: true, text: '', error: null, commit: null, ...end }] : [])] }),
    });
    for (const bad of [{ stray: 'memory/_stray/x' }, { stray: '.board/../.git' }, { stray: '.board/stray-x', moved: 'a' }, { moved: [''] }]) {
      const res = await post(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_events');
    }
    release(s, 'go-held');
    await ended(s, waiting);
  });

  it('take back a commit the assistant made itself, in a commit of its own', async () => {
    const s = await setup();
    const before = head(s);
    const run = await send(s, 'Commit it [fake:shell-edit widgets/notes/widget.json] [fake:shell-edit widgets/extra/index.html] [fake:commit]');
    await ended(s, run);
    expect(endOf(s, run)).toMatchObject({ commit: null, reverted: ['widgets/extra/index.html', 'widgets/notes/widget.json'], stray: `.board/stray-${run.id}`, moved: ['widgets/extra/index.html'] });
    expect(read(s, `.board/stray-${run.id}/widgets/extra/index.html`)).toContain('written by a script');
    expect(git(s.ws.dir, s.ws.env, 'log', '--format=%s', `${before}..HEAD`).split('\n')).toEqual([UNDO_MESSAGE, 'agent commit']);
    expect(git(s.ws.dir, s.ws.env, 'diff', before, 'HEAD')).toBe('');
    expect(git(s.ws.dir, s.ws.env, 'status', '--porcelain')).toBe('');
    expect(s.log.has('run.undo-commit')).toBe(true);
  });

  for (const agent of ['codex'] as const) {
    it(`with ${agent} rely on the check after the run`, async () => {
      const s = await setup(agent);
      const run = await send(s, 'Fix it [fake:edit widgets/notes/index.html]');
      await ended(s, run);
      expect(endOf(s, run)).toMatchObject({ ok: true, reverted: ['widgets/notes/index.html'] });
      expect(asCommitted(s, 'widgets/notes/index.html')).toBe(true);
      const start = s.log.events.find((e) => e.event === 'run.start' && e.fields.run === run.id)!;
      expect(String(start.fields.protection)).toMatch(/^the check after the run only/);
    });
  }

  it('with Antigravity rely on its deny rules as well', async () => {
    const s = await setup('antigravity');
    const run = await send(s, 'Fix it [fake:edit widgets/notes/index.html] [fake:edit memory/garden.md]');
    await ended(s, run);
    const end = endOf(s, run);
    expect(end.text).toContain('not allowed to edit widgets/notes/index.html');
    expect(end.reverted).toBeUndefined();
    expect(fs.existsSync(path.join(s.ws.dir, 'memory/garden.md'))).toBe(true);
  });

  it('run once more without the file-edit rules when the CLI fails at once on them', async () => {
    const s = await setup();
    const run = await send(s, 'Hello [fake:guard-crash] [fake:shell-edit widgets/notes/widget.json]');
    await ended(s, run);
    expect(endOf(s, run)).toMatchObject({ ok: true, reverted: ['widgets/notes/widget.json'] });
    expect(s.log.events.find((e) => e.event === 'run.guard-dropped')?.fields).toMatchObject({ run: run.id, agent: 'claude' });
  });

  it('pass a connector tool call through as an activity, with the file-edit rules in place', async () => {
    const s = await setup();
    const run = await send(s, "What's on today? [fake:mcp claude_ai_Google_Calendar list_events]");
    await ended(s, run);
    expect(eventsOf(s, run).filter((e) => e.type === 'activity')).toEqual([
      { type: 'activity', label: 'Using Google Calendar (list_events)', labelSaid: { code: 'activity.using_connector', values: { connector: 'Google Calendar', tool: 'list_events' } } },
    ]);
    expect(endOf(s, run)).toMatchObject({ ok: true, text: expect.stringContaining('used claude_ai_Google_Calendar list_events') });
    expect(String(s.log.events.find((e) => e.event === 'run.start' && e.fields.run === run.id)?.fields.protection)).toContain('deny rules');
  });

  it('can send a build suggestion, which the hub attaches to the answer', async () => {
    const s = await setup();
    const run = await send(s, 'I want trains [fake:board suggest-build Add a widget with the next trains]');
    await ended(s, run);
    expect(endOf(s, run).text).toContain('suggest-build Add a widget with the next trains: exit 0');
    expect(s.user.chat.messages.at(-1)).toMatchObject({ role: 'agent', conversation: 'assistant', suggestion: { request: 'Add a widget with the next trains' } });
  });

  it('leave the files when a builder run was going at the start', async () => {
    const s = await setup();
    const build = await send(s, 'Long build [fake:mark b-running] [fake:wait-for b-go]', 'builder');
    await marked(s, 'b-running');
    const run = await send(s, 'Quick question [fake:shell-edit widgets/notes/widget.json]');
    await ended(s, run);
    expect(build.status).toBe('running');
    expect(endOf(s, run).reverted).toBeUndefined();
    expect(read(s, 'widgets/notes/widget.json')).toContain('written by a script');
    expect(s.log.events.find((e) => e.event === 'run.check-skipped' && e.fields.run === run.id)).toBeTruthy();
    release(s, 'b-go');
    await ended(s, build);
    // The builder's commit takes in whatever is in the folder, the assistant's change included.
    expect(endOf(s, build).commit).toBe(head(s));
    expect(committed(s, 'widgets/notes/widget.json')).toContain('written by a script');
  });

  it('leave the files when a builder run started and ended during the assistant run', async () => {
    const s = await setup();
    const run = await send(s, 'Think [fake:shell-edit widgets/notes/widget.json] [fake:mark a-edited] [fake:wait-for a-go]');
    await marked(s, 'a-edited');
    const build = await send(s, 'Build [fake:edit widgets/clock/index.html]', 'builder');
    await ended(s, build);
    expect(run.status).toBe('running');
    release(s, 'a-go');
    await ended(s, run);
    expect(endOf(s, run).reverted).toBeUndefined();
    expect(s.log.events.find((e) => e.event === 'run.check-skipped' && e.fields.run === run.id)?.fields.reason).toContain('cannot be told apart');
  });

  it('a restore during an assistant run counts as an overlap', async () => {
    const s = await setup();
    const first = head(s);
    write(s.ws.dir, 'widgets/notes/index.html', '<p>second version</p>');
    git(s.ws.dir, s.ws.env, 'commit', '-qam', 'Second version');
    await s.hub.waitFor(() => s.user.history?.head === head(s), 10_000, 'history');
    const run = await send(s, 'Wait [fake:mark a-running] [fake:wait-for a-go]');
    await marked(s, 'a-running');
    const restore = await call(s.hub, s.cookie, 'POST', '/api/history/restore', { sha: first });
    expect(restore.status).toBe(202);
    await s.hub.waitFor(() => s.user.outcomes.find((o) => o.trigger.id === restore.json.trigger), 10_000, 'restore');
    release(s, 'a-go');
    await ended(s, run);
    expect(endOf(s, run).reverted).toBeUndefined();
    expect(read(s, 'widgets/notes/index.html')).toBe(git(s.ws.dir, s.ws.env, 'show', `${first}:widgets/notes/index.html`));
  });
});

describe('an assistant run and a builder run at the same time', () => {
  it('both run, and only the builder commits', async () => {
    const s = await setup();
    const build = await send(s, 'Add a clock\n[fake:edit widgets/clock/index.html] [fake:mark b-running] [fake:wait-for go]', 'builder');
    const ask = await send(s, 'How is my day? [fake:mark a-running] [fake:wait-for go]');
    await marked(s, 'b-running');
    await marked(s, 'a-running');
    expect([build.status, ask.status]).toEqual(['running', 'running']);
    release(s, 'go');
    await ended(s, build);
    await ended(s, ask);
    expect(endOf(s, build)).toMatchObject({ ok: true, commit: head(s) });
    expect(git(s.ws.dir, s.ws.env, 'log', '-1', '--format=%s')).toBe('Add a clock');
    expect(endOf(s, ask)).toMatchObject({ ok: true, commit: null });
    expect(endOf(s, ask).reverted).toBeUndefined();
    // They really overlapped.
    expect(Date.parse(ask.startedAt!)).toBeLessThan(Date.parse(build.endedAt!));
    expect(Date.parse(build.startedAt!)).toBeLessThan(Date.parse(ask.endedAt!));
  });
});

describe('trigger checks', () => {
  it('a run needs its mode, a run token, a model and a thinking level, and a routine never runs as the builder', async () => {
    const s = await setup();
    const base = { type: 'agent-run', agent: 'claude', prompt: 'x', conversation: 'c_y', newConversation: true };
    const token = `br_${'y'.repeat(43)}`;
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_d', origin: 'chat', runToken: token, model: null, effort: null }).outcome).toMatchObject({ ok: false, message: 'agent-run needs a "mode"' });
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_f', mode: 'builder', origin: 'chat' }).outcome).toMatchObject({ ok: false, message: 'a builder run needs a valid "runToken"' });
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_g', mode: 'builder', origin: 'chat', runToken: token, effort: null }).outcome).toMatchObject({ ok: false, message: 'agent-run needs "model" and "effort" (each null for the CLI\'s own)' });
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_a', mode: 'assistant', origin: 'chat' }).outcome).toMatchObject({ ok: false, message: 'an assistant run needs a valid "runToken"' });
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_b', mode: 'builder', origin: 'routine' }).outcome).toMatchObject({ ok: false, message: 'a routine runs as the assistant' });
    expect(await s.hub.sendTrigger('ann', { ...base, run: 'run_c', mode: 'helper' }).outcome).toMatchObject({ ok: false, message: 'unknown mode "helper"' });
  });
});

describe('routine runs', () => {
  it('a routine\'s run is stopped by the trigger that stops a chat run (run-cancel)', async () => {
    const s = await setup();
    const created = await call(s.hub, s.cookie, 'POST', '/api/routines', { title: 'Long', prompt: 'Wait [fake:mark routine-going] [fake:wait-for never]', schedule: { kind: 'daily', times: ['07:00'] } });
    const started = await call(s.hub, s.cookie, 'POST', `/api/routines/${created.json.id}/run`);
    const run = s.user.chat.runs.get(started.json.run.id)!;
    await marked(s, 'routine-going');
    const outcome = await s.hub.sendTrigger('ann', { type: 'run-cancel', run: run.id }).outcome;
    expect(outcome).toMatchObject({ ok: true });
    await ended(s, run);
    expect(run).toMatchObject({ status: 'cancelled', origin: 'routine' });
    expect(s.log.events.find((e) => e.event === 'run.cancel')?.fields).toMatchObject({ run: run.id, mode: 'assistant' });
  });

  it('get the assistant preamble before the hub\'s routine prompt, always in a fresh session that is not kept', async () => {
    const s = await setup();
    const chat = await send(s, 'My name is Ann');
    await ended(s, chat);
    const created = await call(s.hub, s.cookie, 'POST', '/api/routines', { title: 'Morning', prompt: 'Look at the weather.', schedule: { kind: 'daily', times: ['07:00'] } });
    expect(created.status).toBe(201);
    const started = await call(s.hub, s.cookie, 'POST', `/api/routines/${created.json.id}/run`);
    expect(started.status).toBe(202);
    const run = s.user.chat.runs.get(started.json.run.id)!;
    await ended(s, run);
    expect(run).toMatchObject({ status: 'done', origin: 'routine', mode: 'assistant', conversation: 'assistant', routine: { id: created.json.id, title: 'Morning' } });
    const hubPrompt = routinePrompt('Morning', 'Look at the weather.', true);
    const trigger = s.user.outcomes.find((o) => o.trigger.run === run.id)!.trigger;
    expect(trigger).toMatchObject({ mode: 'assistant', origin: 'routine', conversation: `routine:${created.json.id}`, newConversation: true, routine: { id: created.json.id, title: 'Morning', quiet: true }, prompt: hubPrompt });
    expect(allPrompts(s).map((prompts) => prompts.map(unbriefed))).toContainEqual([`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n\n${hubPrompt}`]);
    // Not the chat's session, and none kept for the routine.
    expect(endOf(s, run).text).not.toContain('You said before');
    expect(storeKeys(s)).toEqual([expect.stringMatching(/^assistant:c_/)]);
    expect(s.user.chat.messages.at(-1)).toMatchObject({ role: 'agent', routine: { id: created.json.id, title: 'Morning' }, text: expect.stringContaining('Look at the weather.') });
    expect(s.user.routines[0]!.lastRun).toMatchObject({ ok: true, run: run.id });

    // Quiet, and nothing to tell: no message.
    await call(s.hub, s.cookie, 'PATCH', `/api/routines/${created.json.id}`, { prompt: 'Anything new? [fake:say NOTHING]' });
    const count = s.user.chat.messages.length;
    const again = await call(s.hub, s.cookie, 'POST', `/api/routines/${created.json.id}/run`);
    await ended(s, s.user.chat.runs.get(again.json.run.id)!);
    expect(s.user.chat.messages).toHaveLength(count);
    expect((await call(s.hub, s.cookie, 'GET', '/api/routines')).json).toMatchObject({ runsToday: 2, dailyLimit: 48, timezone: 'UTC' });
    expect(storeKeys(s)).toHaveLength(1);
  });

  it('never resume a session, even when the trigger does not ask for a new one', async () => {
    const s = await setup();
    const trigger = { type: 'agent-run', agent: 'claude', prompt: 'This is the routine "Evening", running by itself.\n\nSum up the day.', conversation: 'routine:rt_evening', newConversation: false, mode: 'assistant', origin: 'routine', model: null, effort: null, notes: { own: null, read: 'all' } };
    for (const run of ['run_evening1', 'run_evening2']) {
      // The first run's slot frees once its events are delivered; until then the runner says it is busy.
      await until(async () => (await s.hub.sendTrigger('ann', { ...trigger, run, runToken: `br_${'b'.repeat(43)}` }).outcome).ok, 10_000, `${run} taken`);
      await until(() => s.log.events.some((e) => e.event === 'run.end' && e.fields.run === run), 10_000, run);
    }
    expect(allPrompts(s).filter((p) => p.some((x) => x.includes('Sum up the day.')))).toEqual([
      [`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n\n${trigger.prompt}`],
      [`${ASSISTANT_PREAMBLE}\n${notesLine(BOARD_NOTES)}\n\n${trigger.prompt}`],
    ]);
    expect(storeKeys(s)).toEqual([]);
    expect(s.log.events.find((e) => e.event === 'run.start' && e.fields.run === 'run_evening1')?.fields).toMatchObject({ origin: 'routine', resume: false });
  });
});

describe('memory/', () => {
  it('is excluded from git, so a note never reaches a commit or a snapshot', async () => {
    const s = await setup();
    expect(fs.readFileSync(path.join(s.ws.dir, '.git/info/exclude'), 'utf8')).toMatch(/^\/memory\/$/m);
    write(s.ws.dir, 'memory/people.md', '- 2026-11-25: Ann likes trains.\n');
    write(s.ws.dir, 'memory/board.json', '{"not":"a board"}');
    const build = await send(s, 'Add a clock [fake:edit widgets/clock/index.html]', 'builder');
    await ended(s, build);
    expect(endOf(s, build).commit).toBe(head(s));
    expect(git(s.ws.dir, s.ws.env, 'ls-files')).not.toContain('memory');
    await s.hub.waitFor(() => s.user.snapshots.published?.commit === head(s) && s.user.snapshots.draft?.commit === head(s), 10_000, 'snapshots of the new commit');
    for (const kind of ['draft', 'published'] as const) {
      const files = Object.keys(s.user.snapshots[kind]!.files);
      expect(files).toContain('widgets/clock/index.html');
      expect(files.filter((f) => f.includes('memory'))).toEqual([]);
    }
  });

  it('stays as a run leaves it in a repository that holds notes from before they were excluded', async () => {
    const s = await setup();
    write(s.ws.dir, 'memory/people.md', '- Ann likes trains.\n');
    write(s.ws.dir, 'memory/old.md', '- Gone soon.\n');
    git(s.ws.dir, s.ws.env, 'add', '--force', '--', 'memory');
    git(s.ws.dir, s.ws.env, 'commit', '--quiet', '-m', 'Everything');
    const before = read(s, 'board.json');
    const run = await send(s, 'Note it [fake:shell-edit memory/people.md] [fake:shell-edit board.json]');
    fs.rmSync(path.join(s.ws.dir, 'memory/old.md'));
    await ended(s, run);
    expect(read(s, 'memory/people.md')).toContain('written by a script');
    expect(fs.existsSync(path.join(s.ws.dir, 'memory/old.md'))).toBe(false);
    expect(read(s, 'board.json')).toBe(before);
    expect(endOf(s, run).reverted).toEqual(['board.json']);
  });
});
