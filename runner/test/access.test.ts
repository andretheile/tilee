// How long an agent stays signed in, on the runner's own clock: when an agent's time is up it is
// signed out, also without the hub; a pause stops runs and never signs out. These tests drive
// AgentAccess with a clock moved by hand and with CLIs that answer at once, so that every way the
// limit could silently fail is tried without waiting: the hub unreachable at the end, the workspace
// off across it, a clock that moved, a record that is missing or broken, a sign-out that fails, a
// sign-in right after a sign-out.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentAccess, DEFAULT_ACCESS_TIMINGS, type AccessTimings } from '../src/access.ts';
import { DETAIL_MAX } from '../src/agents-report.ts';
import { ADAPTERS } from '../src/agents/index.ts';
import type { AgentName, AgentState, CommandResult, RunCommand } from '../src/agents/types.ts';
import { AGENT_NAMES } from '../src/agents/types.ts';
import { HubError } from '../src/hub.ts';
import { cleanupTmp, memoryLogger, tmpDir, until } from './helpers.ts';
import { HOUR, MINUTE, ManualClock } from './manual-clock.ts';

afterEach(() => cleanupTmp());

type Scenario = 'normal' | 'fail' | 'hang' | 'keep' | 'fail-gone' | 'missing' | 'throw';
const AGY_LOGIN = '/opt/board/runner/exec/board-agy-login';
const COPILOT_LOGIN = '/opt/board/runner/exec/board-copilot-login';
const BINARY: Record<AgentName, string> = { claude: 'claude', codex: 'codex', cursor: 'agent', antigravity: 'agy', copilot: 'copilot', opencode: 'opencode' };

/** CLIs that answer at once, the way the real ones do for status and sign-out (see src/agents). */
function stubCli(logins: Record<string, boolean>, scenario: Record<string, Scenario>, calls: string[]): RunCommand {
  return async (command, args): Promise<CommandResult> => {
    calls.push(`${command} ${args.join(' ')}`);
    // Antigravity's and GitHub Copilot CLI's status and sign-out are the
    // image's programs, run as agy and as copilot.
    if (command === AGY_LOGIN || command === COPILOT_LOGIN) {
      const cli = command === AGY_LOGIN ? 'agy' : 'copilot';
      const how = scenario[cli] ?? 'normal';
      if (args[0] === 'sign-out') {
        if (how === 'fail') return { code: 3, stdout: '', stderr: `${path.basename(command)}: refused` };
        const had = logins[cli] === true;
        if (how !== 'keep') logins[cli] = false;
        return { code: 0, stdout: JSON.stringify({ removed: had }), stderr: '' };
      }
      return { code: 0, stdout: JSON.stringify(logins[cli] ? { state: 'signed-in', stamp: '0123456789abcdef' } : { state: 'signed-out', why: 'no-file' }), stderr: '' };
    }
    const how = scenario[command] ?? 'normal';
    if (how === 'missing') return { code: null, stdout: '', stderr: '', failure: 'missing' };
    const signedIn = logins[command] === true;
    const isLogout = (command === 'claude' && args[1] === 'logout') || args[0] === 'logout';
    if (isLogout) {
      if (how === 'hang') return { code: null, stdout: '', stderr: '', failure: 'timeout' };
      if (how === 'throw') throw new Error('spawn failed');
      if (how === 'fail') return { code: 1, stdout: '', stderr: 'Error: keyring' };
      if (how !== 'keep') logins[command] = false;
      return how === 'fail-gone' ? { code: 1, stdout: '', stderr: 'not logged in' } : { code: 0, stdout: 'Logged out', stderr: '' };
    }
    if (command === 'claude') return { code: signedIn ? 0 : 1, stdout: JSON.stringify({ loggedIn: signedIn, authMethod: signedIn ? 'claude.ai' : 'none' }), stderr: '' };
    if (command === 'codex') return signedIn ? { code: 0, stdout: 'Logged in using ChatGPT\n', stderr: '' } : { code: 1, stdout: '', stderr: 'Not logged in\n' };
    if (command === 'agent') return { code: 0, stdout: JSON.stringify({ isAuthenticated: signedIn }), stderr: '' };
    return { code: 64, stdout: '', stderr: '' };
  };
}

interface HarnessOptions {
  timings?: Partial<AccessTimings>;
  fetch?: () => Promise<unknown>;
  record?: unknown;
  rawRecord?: string;
  signedIn?: AgentName[];
  scenario?: Partial<Record<AgentName, Scenario>>;
  clock?: ManualClock;
  home?: string;
}

function harness(opts: HarnessOptions = {}) {
  const home = opts.home ?? tmpDir('access-');
  const file = path.join(home, '.board', 'agent-access.json');
  if (opts.record !== undefined || opts.rawRecord !== undefined) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, opts.rawRecord ?? JSON.stringify(opts.record), { mode: 0o600 });
  }
  const clock = opts.clock ?? new ManualClock();
  const log = memoryLogger();
  const logins: Record<string, boolean> = Object.fromEntries((opts.signedIn ?? ['claude', 'codex', 'cursor']).map((a) => [BINARY[a], true]));
  const scenario: Record<string, Scenario> = Object.fromEntries(Object.entries(opts.scenario ?? {}).map(([a, s]) => [BINARY[a as AgentName], s]));
  const calls: string[] = [];
  const stopped: Array<{ agent: AgentName; kind: string; message: string; dropSession: boolean }> = [];
  const forgotten: AgentName[] = [];
  const reports: string[] = [];
  let marks = 0;
  const access = new AgentAccess({
    file,
    adapters: ADAPTERS,
    cli: stubCli(logins, scenario, calls),
    // The hub cannot be reached unless a test says otherwise.
    fetchAccess: opts.fetch ?? (() => Promise.reject(new Error('unreachable'))),
    log,
    clock,
    timings: { ...DEFAULT_ACCESS_TIMINGS, runWaitMs: 200, ...opts.timings },
    retryMinMs: 5,
    retryMaxMs: 20,
    stopRuns: async (agent, error, dropSession) => {
      stopped.push({ agent, ...error, dropSession });
    },
    forgetSessions: (agent) => forgotten.push(agent),
    report: (reason) => reports.push(reason),
    markReport: () => {
      marks += 1;
    },
  });
  const logouts = (agent: AgentName) => calls.filter((c) => c === (agent === 'claude' ? 'claude auth logout' : `${BINARY[agent]} logout`)).length;
  const h = {
    home, file, clock, log, logins, scenario, calls, stopped, forgotten, reports, access, logouts,
    /** How often the agents report was marked to go to the hub again. */
    get marks() {
      return marks;
    },
    /** Loads the record and starts, as the runner does. */
    begin() {
      access.load();
      access.start();
      return h;
    },
    /** An access-set with an end (a choice of 4 hours), or "always" without one. */
    set(agent: AgentName, signedInUntil: number | null) {
      return h.setStay(agent, signedInUntil === null ? 'always' : 4, signedInUntil);
    },
    /** An access-set: the choice and the end. */
    setStay(agent: AgentName, staySignedIn: 'always' | 1 | 4 | 12 | 24, signedInUntil: number | null) {
      return access.handleTrigger({ type: 'access-set', agent, staySignedIn, signedInUntil: signedInUntil === null ? null : new Date(signedInUntil).toISOString() });
    },
    /** What the runner's own check of its CLIs found, asked for now. */
    checked(states: Partial<Record<AgentName, Partial<AgentState>>>) {
      access.noteReport(report(states), clock.monotonic());
    },
    /** Waits until a sign-out of the agent was carried out (it is async: runs, CLI, status). */
    signedOut(agent: AgentName) {
      return until(() => access.view(agent).signedOutFor !== null && h.log.events.some((e) => e.event === 'access.signed-out' && e.fields.agent === agent), 5000, `${agent} signed out`);
    },
    settled() {
      return until(() => !h.log.events.some((e) => e.event === 'access.time-up' && !h.log.events.slice(h.log.events.indexOf(e)).some((f) => ['access.signed-out', 'access.sign-out-failed', 'access.time-up-withdrawn'].includes(f.event))), 5000, 'sign-outs to finish');
    },
  };
  return h;
}

type StoredEntry = { staySignedIn: 'always' | 1 | 4 | 12 | 24 | null; signedInUntil: string | null; paused: boolean; pausedUntil: string | null; signedOutFor: string | null };
const allAlways = (): { version: 1; agents: Record<string, StoredEntry> } => ({
  version: 1,
  agents: Object.fromEntries(AGENT_NAMES.map((a) => [a, { staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null, signedOutFor: null }])),
});
/** The hub's answer to GET /api/workspace/agent-access: "always" for every agent, with `changes` for some. */
const hubAnswer = (changes: Partial<Record<AgentName, Record<string, unknown>>> = {}) => ({
  agents: Object.fromEntries(AGENT_NAMES.map((a) => [a, { staySignedIn: 'always', signedInUntil: null, paused: false, pausedUntil: null, ...changes[a] }])),
});
const report = (states: Partial<Record<AgentName, Partial<AgentState>>>): Record<AgentName, AgentState> =>
  Object.fromEntries(AGENT_NAMES.map((a) => [a, { installed: true, version: '1', signedIn: false, method: null, expiresAt: null, detail: '', ...states[a] }])) as Record<AgentName, AgentState>;
/** Lets the promise callbacks that a timer started run, without waiting for time. */
const flush = () => new Promise((r) => setImmediate(r));

describe('the end of an agent\'s time, on the runner\'s clock', () => {
  it('signs the agent out at its end without the hub: stops its runs, runs the CLI\'s sign-out, forgets its sessions, reports', async () => {
    const h = harness({ record: allAlways() }).begin();
    const end = h.clock.now() + HOUR;
    expect(await h.set('claude', end)).toEqual({ ok: true, message: '' });
    expect(h.access.refusal('claude')).toBeNull();

    h.clock.advance(HOUR - 1000);
    await flush();
    expect(h.logouts('claude')).toBe(0);
    h.clock.advance(1000);
    await h.signedOut('claude');

    expect(h.stopped).toEqual([
      {
        agent: 'claude',
        kind: 'unavailable',
        message: 'Stopped because the time Claude Code stays signed in has ended; it is being signed out.',
        // With the code and values the page says it with.
        messageSaid: { code: 'access.stopped_time', values: { agent: 'Claude Code' } },
        dropSession: true,
      },
    ]);
    expect(h.calls).toEqual(['claude auth logout', 'claude auth status --json']);
    expect(h.logins.claude).toBe(false);
    expect(h.forgotten).toContain('claude');
    expect(h.reports).toEqual(['sign-out']);
    expect(h.access.view('claude')).toMatchObject({ signedOutFor: new Date(end).toISOString(), problem: null });
    expect(h.access.refusal('claude')).toBe(`The time Claude Code stays signed in ended at ${new Date(end).toISOString()}, so the run was not started. Sign in again in Settings, Agent sign-in.`);
    // The others are untouched, and nothing is done twice.
    expect(h.logins.codex).toBe(true);
    h.clock.advance(10 * MINUTE);
    await flush();
    expect(h.logouts('claude')).toBe(1);
    // Nothing of a login is in the log.
    expect(h.log.lines.join('\n')).not.toMatch(/Logged out|loggedIn|token/i);
  });

  it('keeps two agents with different limits apart', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.set('claude', h.clock.now() + HOUR);
    await h.set('codex', h.clock.now() + 4 * HOUR);
    h.clock.advance(HOUR);
    await h.signedOut('claude');
    expect(h.logouts('codex')).toBe(0);
    expect(h.access.refusal('codex')).toBeNull();
    h.clock.advance(3 * HOUR);
    await h.signedOut('codex');
    expect(h.logins).toMatchObject({ claude: false, codex: false, agent: true });
    expect(h.stopped.map((s) => s.agent)).toEqual(['claude', 'codex']);
  });

  it('an extension that arrives just before the end keeps the login', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.set('claude', h.clock.now() + HOUR);
    h.clock.advance(HOUR - 1);
    await h.set('claude', h.clock.now() + 4 * HOUR);
    h.clock.advance(HOUR);
    await flush();
    expect(h.logouts('claude')).toBe(0);
    expect(h.access.refusal('claude')).toBeNull();
    h.clock.advance(3 * HOUR);
    await h.signedOut('claude');
  });

  it('an access-set with a time that has passed signs out at once; null means always', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.set('claude', h.clock.now() - MINUTE);
    await h.signedOut('claude');
    expect(h.log.events.find((e) => e.event === 'access.set')?.fields).toMatchObject({ agent: 'claude', passed: true });

    await h.set('codex', null);
    h.clock.advance(1000 * HOUR);
    await flush();
    expect(h.logouts('codex')).toBe(0);
    expect(h.access.refusal('codex')).toBeNull();
  });

  it('refuses a malformed trigger and changes nothing', async () => {
    const h = harness({ record: allAlways() }).begin();
    expect(await h.access.handleTrigger({ type: 'access-set', agent: 'claude' })).toMatchObject({ ok: false, message: expect.stringContaining('needs "signedInUntil"') });
    expect(await h.access.handleTrigger({ type: 'access-set', agent: 'claude', signedInUntil: 'tomorrow' })).toMatchObject({ ok: false });
    expect(await h.access.handleTrigger({ type: 'access-set', agent: 'claude', signedInUntil: 1767225600000 })).toMatchObject({ ok: false });
    expect(await h.access.handleTrigger({ type: 'pause', agent: 'nobody', until: null })).toMatchObject({ ok: false, message: 'unknown agent "nobody"' });
    expect(await h.access.handleTrigger({ type: 'pause', agent: 'claude', until: 'soon' })).toMatchObject({ ok: false });
    expect(h.access.view('claude')).toMatchObject({ signedInUntil: null, paused: false });
  });

  it('notices a wall clock that jumped past the end within the check interval, and refuses runs at once', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.set('claude', h.clock.now() + 12 * HOUR);
    // Set by hand, or a host that slept: the wall clock moved, the monotonic one did not.
    h.clock.jumpWall(13 * HOUR);
    expect(h.access.refusal('claude')).toContain('ended at');
    await flush();
    expect(h.logouts('claude')).toBe(0);
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.checkMs);
    await h.signedOut('claude');
  });

  it('a wall clock set back does not lengthen the time: the monotonic clock ends it', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.set('claude', h.clock.now() + HOUR);
    h.clock.jumpWall(-3 * HOUR);
    h.clock.advance(HOUR - 1000);
    await flush();
    expect(h.logouts('claude')).toBe(0);
    h.clock.advance(1000);
    await h.signedOut('claude');
  });

  it('the workspace switched off across the end: signs out on start, from the record, without the hub', async () => {
    const clock = new ManualClock();
    const end = clock.now() - 3 * HOUR;
    const record = allAlways();
    record.agents.claude = { staySignedIn: 4, signedInUntil: new Date(end).toISOString(), paused: false, pausedUntil: null, signedOutFor: null };
    const h = harness({ clock, record }).begin();
    await h.signedOut('claude');
    expect(h.logins.claude).toBe(false);
    expect(h.access.view('claude').signedOutFor).toBe(new Date(end).toISOString());

    // Started once more: the record says it was done, so nothing runs again.
    const again = harness({ clock, home: h.home, signedIn: [] }).begin();
    await flush();
    expect(again.calls).toEqual([]);
    expect(again.access.refusal('claude')).toContain('ended at');
  });

  it('a pause stops the agent\'s runs, never signs out, and is over at its end without a trigger', async () => {
    const h = harness({ record: allAlways() }).begin();
    const end = h.clock.now() + 8 * HOUR;
    expect(await h.access.handleTrigger({ type: 'pause', agent: 'claude', until: new Date(end).toISOString() })).toEqual({ ok: true, message: '' });
    expect(h.stopped).toEqual([{ agent: 'claude', kind: 'unavailable', message: 'Stopped because Claude Code was paused.', messageSaid: { code: 'access.stopped_paused', values: { agent: 'Claude Code' } }, dropSession: false }]);
    expect(h.access.refusal('claude')).toBe(`Claude Code is paused until ${new Date(end).toISOString()}, so the run was not started.`);
    expect(h.access.refusal('codex')).toBeNull();
    h.clock.advance(8 * HOUR - 1);
    expect(h.access.refusal('claude')).not.toBeNull();
    h.clock.advance(1);
    expect(h.access.refusal('claude')).toBeNull();
    expect(h.log.has('access.pause-ended')).toBe(true);
    expect(h.calls.filter((c) => c.includes('logout'))).toEqual([]);
    expect(JSON.parse(fs.readFileSync(h.file, 'utf8')).agents.claude).toMatchObject({ paused: false, pausedUntil: null });

    // Until resumed.
    await h.access.handleTrigger({ type: 'pause', agent: 'claude', until: null });
    h.clock.advance(1000 * HOUR);
    expect(h.access.refusal('claude')).toBe('Claude Code is paused until you resume it, so the run was not started.');
    await h.access.handleTrigger({ type: 'resume', agent: 'claude' });
    expect(h.access.refusal('claude')).toBeNull();
    expect(h.calls.filter((c) => c.includes('logout'))).toEqual([]);
  });

  it('a pause does not end early when the wall clock jumps forward', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.access.handleTrigger({ type: 'pause', agent: 'claude', until: new Date(h.clock.now() + HOUR).toISOString() });
    h.clock.jumpWall(2 * HOUR);
    expect(h.access.refusal('claude')).toContain('paused');
    h.clock.advance(HOUR);
    expect(h.access.refusal('claude')).toBeNull();
  });

  it('time up and paused: the refusal says which, the end first', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.access.handleTrigger({ type: 'pause', agent: 'claude', until: null });
    await h.set('claude', h.clock.now() - 1);
    expect(h.access.refusal('claude')).toContain('ended at');
    await h.settled();
  });
});

describe('the record in ~/.board/agent-access.json', () => {
  it('is written atomically, mode 600, and read back by the next start', async () => {
    const h = harness({ record: allAlways() }).begin();
    const end = h.clock.now() + 4 * HOUR;
    await h.set('codex', end);
    await h.access.handleTrigger({ type: 'pause', agent: 'cursor', until: null });
    expect(fs.statSync(h.file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(h.file))).toEqual(['agent-access.json']);
    const saved = JSON.parse(fs.readFileSync(h.file, 'utf8'));
    expect(saved).toEqual({
      version: 1,
      agents: {
        claude: { staySignedIn: 'always', signedInUntil: null, endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null },
        codex: { staySignedIn: 4, signedInUntil: new Date(end).toISOString(), endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null },
        cursor: { staySignedIn: 'always', signedInUntil: null, endByRunner: false, paused: true, pausedUntil: null, signedOutFor: null },
        antigravity: { staySignedIn: 'always', signedInUntil: null, endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null },
        copilot: { staySignedIn: 'always', signedInUntil: null, endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null },
        opencode: { staySignedIn: 'always', signedInUntil: null, endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null },
      },
    });
    const next = harness({ home: h.home, clock: h.clock }).begin();
    expect(next.access.view('codex')).toMatchObject({ known: true, signedInUntil: new Date(end).toISOString() });
    expect(next.access.refusal('cursor')).toContain('paused');
  });

  it('a record that others may read is made private again', () => {
    const h = harness({ record: allAlways() });
    fs.chmodSync(h.file, 0o644);
    h.begin();
    expect(fs.statSync(h.file).mode & 0o777).toBe(0o600);
    expect(h.log.has('access.mode-fixed')).toBe(true);
  });

  it('a missing record (the first start, also after the upgrade) is unknown, never always, and never leads to a sign-out', async () => {
    const h = harness({ signedIn: ['claude', 'codex'] }).begin();
    expect(h.log.events.filter((e) => e.event === 'access.no-record')).toHaveLength(1);
    for (const agent of AGENT_NAMES) {
      expect(h.access.view(agent)).toMatchObject({ known: false, unknownWhy: 'no-record' });
      expect(h.access.refusal(agent)).toBe(`The runner does not know yet how long ${ADAPTERS[agent].label} may stay signed in: it has no record of it, and the hub has not answered. The run was not started.`);
    }
    // However long the hub takes: no timer, no sign-out, nothing written.
    expect(h.clock.pending).toBe(0);
    h.clock.advance(24 * HOUR);
    await flush();
    expect(h.calls).toEqual([]);
    expect(h.log.has('access.unknown-time-up')).toBe(false);
    expect(h.logins).toMatchObject({ claude: true, codex: true });
    expect(fs.existsSync(h.file)).toBe(false);
    expect(h.access.refusal('claude')).toContain('has no record');
  });

  it('agents still unknown for want of a record are written as such, and stay without a sign-out after a restart', async () => {
    const h = harness().begin();
    await h.set('claude', h.clock.now() + HOUR);
    expect(JSON.parse(fs.readFileSync(h.file, 'utf8')).agents.codex).toEqual({ unknown: 'no-record' });
    await h.access.stop(); // the workspace is switched off
    const next = harness({ home: h.home, clock: h.clock }).begin();
    expect(next.access.view('codex')).toMatchObject({ known: false, unknownWhy: 'no-record' });
    expect(next.access.view('claude').known).toBe(true);
    expect(next.clock.pending).toBe(1); // claude's end only
    next.clock.advance(HOUR - 1);
    await flush();
    expect(next.calls).toEqual([]);
    next.clock.advance(1);
    await next.signedOut('claude');
    next.clock.advance(24 * HOUR);
    await flush();
    expect(next.logouts('codex')).toBe(0);
  });

  it('a record that exists but is not JSON is moved aside; without the hub, every agent is signed out after 2 minutes', async () => {
    const h = harness({ rawRecord: 'this is not a record', signedIn: ['claude', 'codex'] }).begin();
    expect(h.log.has('access.unreadable')).toBe(true);
    for (const agent of AGENT_NAMES) expect(h.access.refusal(agent)).toContain('its record could not be read');
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.unknownGraceMs - 1);
    await flush();
    expect(h.calls).toEqual([]);
    h.clock.advance(1);
    await h.signedOut('claude');
    await h.signedOut('codex');
    await h.signedOut('cursor');
    // Antigravity is signed out the same way, through the image's program.
    await h.signedOut('antigravity');
    // GitHub Copilot CLI too, through its program.
    await h.signedOut('copilot');
    expect(h.log.events.find((e) => e.event === 'access.unknown-time-up')?.fields.agents).toBe('claude,codex,cursor,antigravity,copilot,opencode');
    expect(h.logins).toMatchObject({ claude: false, codex: false });
    expect(h.access.view('antigravity').problem).toBeNull();
    expect(h.calls).toContain(`${AGY_LOGIN} sign-out`);
    expect(h.calls.some((c) => c.startsWith('agy'))).toBe(false); // agy itself is not started for it
    // The record now says so, and a restart without the hub keeps refusing.
    const next = harness({ home: h.home, clock: h.clock, signedIn: [] }).begin();
    await flush();
    expect(next.access.refusal('claude')).toContain('ended at');
    expect(next.calls).toEqual([]);
  });

  it('a missing record and a hub that answers in time: nothing is signed out', async () => {
    const h = harness({ fetch: async () => hubAnswer() }).begin();
    h.access.connected();
    await until(() => h.log.has('access.fetched'), 5000, 'the answer');
    expect(h.access.refusal('claude')).toBeNull();
    // The agents are checked again, now that their CLIs may be asked for their models.
    expect(h.reports).toEqual(['access-known']);
    h.access.connected();
    await until(() => h.log.events.filter((e) => e.event === 'access.fetched').length === 2, 5000, 'the second answer');
    expect(h.reports).toEqual(['access-known']); // known already: no further check
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.unknownGraceMs * 10);
    await flush();
    expect(h.calls).toEqual([]);
    expect(h.clock.pending).toBe(0);
    expect(JSON.parse(fs.readFileSync(h.file, 'utf8')).agents.claude).toEqual({ staySignedIn: 'always', signedInUntil: null, endByRunner: false, paused: false, pausedUntil: null, signedOutFor: null });
  });

  it('a half-written record is moved aside and counts as unknown', async () => {
    const h = harness({ rawRecord: '{"version":1,"agents":{"claude":{"signedInUntil":"2026-11-25T1' }).begin();
    expect(h.log.events.find((e) => e.event === 'access.unreadable')?.fields).toMatchObject({ reason: 'not valid JSON in the expected shape' });
    expect(fs.existsSync(h.file)).toBe(false);
    expect(fs.readdirSync(path.dirname(h.file)).some((f) => f.startsWith('agent-access.json.unreadable-'))).toBe(true);
    expect(h.access.view('claude')).toMatchObject({ known: false, unknownWhy: 'unreadable' });
    expect(h.access.refusal('claude')).toContain('its record could not be read');
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.unknownGraceMs);
    await h.signedOut('claude');
  });

  it('an entry that cannot be read counts as unknown for that agent only; one that is missing too', async () => {
    const record = allAlways() as { version: 1; agents: Record<string, unknown> };
    record.agents.claude = { staySignedIn: 'always', signedInUntil: 'not a time', paused: false, pausedUntil: null, signedOutFor: null };
    delete record.agents.codex;
    const h = harness({ record }).begin();
    expect(h.access.view('claude')).toMatchObject({ known: false, unknownWhy: 'unreadable' });
    expect(h.access.view('codex')).toMatchObject({ known: false, unknownWhy: 'unreadable' });
    expect(h.access.view('cursor').known).toBe(true);
    expect(h.log.events.filter((e) => e.event === 'access.entry-unreadable').map((e) => [e.fields.agent, e.fields.reason])).toEqual([['claude', 'not readable'], ['codex', 'missing from the record']]);
    // A pause says nothing about the end: the agent stays unknown, and so does its record.
    await h.access.handleTrigger({ type: 'pause', agent: 'claude', until: null });
    expect(h.access.view('claude').known).toBe(false);
    expect(JSON.parse(fs.readFileSync(h.file, 'utf8')).agents.claude).toEqual({ unknown: 'unreadable' });
    // An access-set does.
    await h.set('claude', null);
    expect(h.access.view('claude').known).toBe(true);
    // The record held something about codex that is lost: signed out when the hub has not answered.
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.unknownGraceMs);
    await h.signedOut('codex');
    expect(h.logouts('claude') + h.logouts('cursor')).toBe(0);
  });

  it('a record that cannot be read at all (a folder in its place) does not crash the runner', async () => {
    const home = tmpDir('access-');
    fs.mkdirSync(path.join(home, '.board', 'agent-access.json'), { recursive: true });
    const h = harness({ home }).begin();
    expect(h.log.events.find((e) => e.event === 'access.unreadable')?.fields.error).toBe('NOTFILE');
    expect(h.access.refusal('claude')).toContain('its record could not be read');
    // Something is there that is not readable: the same deadline as a broken record.
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.unknownGraceMs);
    await h.signedOut('claude');
  });

  it('a record that cannot be written leaves the runner acting on what it holds', async () => {
    const home = tmpDir('access-');
    fs.mkdirSync(path.join(home, '.board'), { recursive: true });
    fs.writeFileSync(path.join(home, '.board', 'agent-access.json'), JSON.stringify(allAlways()));
    const h = harness({ home }).begin();
    fs.chmodSync(path.join(home, '.board'), 0o500);
    try {
      await h.set('claude', h.clock.now() + HOUR);
      expect(h.log.has('access.save-failed')).toBe(true);
      h.clock.advance(HOUR);
      await until(() => h.logouts('claude') === 1, 5000, 'the sign-out');
    } finally {
      fs.chmodSync(path.join(home, '.board'), 0o700);
    }
  });
});

describe('what the hub says', () => {
  it('after a connect, the hub\'s answer replaces what the runner held, and a pause that ended there is over', async () => {
    let answer: unknown = {};
    const h = harness({ record: allAlways(), fetch: async () => answer }).begin();
    const end = h.clock.now() + 4 * HOUR;
    answer = { agents: { ...hubAnswer({ claude: { staySignedIn: 4, signedInUntil: new Date(end).toISOString(), paused: true } }).agents, someday: { x: 1 } } };
    h.access.connected();
    await until(() => h.log.has('access.fetched'), 5000, 'the answer');
    expect(h.access.view('claude')).toMatchObject({ signedInUntil: new Date(end).toISOString(), paused: true });
    expect(h.log.has('access.fetch-invalid')).toBe(false);
    // An entry it cannot read, or one it leaves out, leaves that agent as it was.
    answer = { agents: { claude: { signedInUntil: 5, paused: 'yes' }, codex: { signedInUntil: null, paused: false, pausedUntil: null } } };
    h.access.connected();
    await until(() => h.log.events.filter((e) => e.event === 'access.fetched').length === 2, 5000, 'the second answer');
    expect(h.access.view('claude')).toMatchObject({ signedInUntil: new Date(end).toISOString(), paused: true });
    expect(h.log.events.filter((e) => e.event === 'access.fetch-invalid').map((e) => e.fields.agent)).toEqual([...AGENT_NAMES]);
    expect(h.access.view('codex')).toMatchObject({ known: true, staySignedIn: 'always' });
  });

  it('an answer that was on its way when a trigger came does not undo the trigger', async () => {
    let release!: (v: unknown) => void;
    const h = harness({ record: allAlways(), fetch: () => new Promise((r) => (release = r)) }).begin();
    h.access.connected();
    await until(() => release, 1000, 'the request');
    const end = h.clock.now() + HOUR;
    await h.set('claude', end);
    release(hubAnswer());
    await until(() => h.log.has('access.fetched'), 5000, 'the answer');
    expect(h.access.view('claude').signedInUntil).toBe(new Date(end).toISOString());
  });

  it('a fetch that fails, a 404 like any other, is tried again until the hub answers', async () => {
    let n = 0;
    const failures = [404, 502];
    const h = harness({ fetch: async () => (n < failures.length ? Promise.reject(new HubError('GET', '/api/workspace/agent-access', failures[n++]!, '', '')) : (n++, hubAnswer({ claude: { paused: true } }))) }).begin();
    h.access.connected();
    await until(() => h.log.has('access.fetched'), 5000, 'the answer');
    expect(n).toBe(3);
    expect(h.log.events.filter((e) => e.event === 'access.fetch-failed')).toHaveLength(2);
    expect(h.access.refusal('claude')).toContain('paused');
    expect(h.access.refusal('codex')).toBeNull();
  });

  it('an agent-run of an unknown agent waits briefly for the hub\'s answer', async () => {
    let release!: (v: unknown) => void;
    const h = harness({ fetch: () => new Promise((r) => (release = r)), timings: { runWaitMs: 5000 } }).begin();
    h.access.connected();
    const waiting = h.access.whenKnown('claude').then(() => h.access.refusal('claude'));
    await until(() => release, 1000, 'the request');
    release(hubAnswer());
    expect(await waiting).toBeNull();
  });
});

describe('a sign-out that fails', () => {
  const failing: Array<[Scenario, string]> = [
    ['fail', 'Its time to stay signed in has ended, but it is still signed in after its sign-out (it exited with code 1). The runner tries again; or sign out in a terminal, as the user claude.'],
    ['hang', 'Its time to stay signed in has ended, but it is still signed in after its sign-out (it did not finish within 30 s). The runner tries again; or sign out in a terminal, as the user claude.'],
    ['keep', 'Its time to stay signed in has ended, but it is still signed in after its sign-out (it exited with code 0). The runner tries again; or sign out in a terminal, as the user claude.'],
  ];
  for (const [scenario, text] of failing) {
    it(`(${scenario}) tells the user in the agents report, keeps runs refused, and tries again`, async () => {
      const h = harness({ record: allAlways(), scenario: { claude: scenario } }).begin();
      await h.set('claude', h.clock.now() + HOUR);
      h.clock.advance(HOUR);
      await until(() => h.access.view('claude').problem, 5000, 'the problem');
      expect(h.access.view('claude').problem).toBe(text);
      expect(h.logins.claude).toBe(true);
      expect(h.access.overlay(report({ claude: { signedIn: true } })).claude.detail).toBe(text);
      expect(h.access.refusal('claude')).toContain('ended at');
      expect(h.marks).toBe(1);
      expect(h.log.events.find((e) => e.event === 'access.sign-out-failed')?.level).toBe('error');

      h.clock.advance(DEFAULT_ACCESS_TIMINGS.signOutRetryMs - 1000);
      await flush();
      expect(h.logouts('claude')).toBe(1);
      delete h.scenario.claude;
      h.clock.advance(1000);
      await h.signedOut('claude');
      expect(h.logouts('claude')).toBe(2);
      expect(h.access.view('claude').problem).toBeNull();
      expect(h.access.overlay(report({})).claude.detail).toBe('');
      expect(h.marks).toBe(2);
    });
  }

  it('a sign-out that throws counts as failed and waits for its retry, instead of starting again at once', async () => {
    const h = harness({ record: allAlways(), scenario: { claude: 'throw' } }).begin();
    await h.set('claude', h.clock.now() - 1);
    await until(() => h.access.view('claude').problem, 5000, 'the problem');
    expect(h.log.has('access.sign-out-error')).toBe(true);
    for (let i = 0; i < 20; i++) await flush();
    expect(h.logouts('claude')).toBe(1);
    expect(h.access.refusal('claude')).toContain('ended at');
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.signOutRetryMs);
    await until(() => h.logouts('claude') === 2, 5000, 'the retry');
  });

  it('a sign-out that exits with an error but leaves no login counts as done', async () => {
    const h = harness({ record: allAlways(), scenario: { claude: 'fail-gone' } }).begin();
    await h.set('claude', h.clock.now() - 1);
    await h.signedOut('claude');
    expect(h.access.view('claude').problem).toBeNull();
  });

  it('a CLI that is missing: the user is told, and it is not tried again until the next start', async () => {
    const h = harness({ record: allAlways(), scenario: { cursor: 'missing' } }).begin();
    await h.set('cursor', h.clock.now() - 1);
    await until(() => h.access.view('cursor').problem, 5000, 'the problem');
    expect(h.access.view('cursor').problem).toBe('Its time to stay signed in has ended, but Cursor is not installed, so it could not be signed out. A login it left in /home/cursor stays until removed in a terminal, as the user cursor.');
    h.clock.advance(10 * DEFAULT_ACCESS_TIMINGS.signOutRetryMs);
    await flush();
    expect(h.logouts('cursor')).toBe(1);
  });

  it('a login removed in a terminal clears the message with the next check', async () => {
    const h = harness({ record: allAlways(), scenario: { claude: 'fail' } }).begin();
    await h.set('claude', h.clock.now() - 1);
    await until(() => h.access.view('claude').problem, 5000, 'the problem');
    // A check asked for before the failure does not count.
    h.access.noteReport(report({ claude: { signedIn: false } }), h.clock.monotonic() - 1);
    expect(h.access.view('claude').problem).not.toBeNull();
    h.access.noteReport(report({ claude: { signedIn: false } }), h.clock.monotonic());
    expect(h.access.view('claude').problem).toBeNull();
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.signOutRetryMs);
    await flush();
    expect(h.logouts('claude')).toBe(1);
  });

  it('"Sign out now" works the same way and clears a message that a time-up left', async () => {
    const h = harness({ record: allAlways(), scenario: { claude: 'fail' } }).begin();
    await h.set('claude', h.clock.now() - 1);
    await until(() => h.access.view('claude').problem, 5000, 'the problem');
    expect(await h.access.signOutRequested('claude')).toEqual({ ok: false, message: "Claude Code's sign-out exited with code 1, and it is still signed in. Sign out in a terminal, as the user claude." });
    delete h.scenario.claude;
    expect(await h.access.signOutRequested('claude')).toEqual({ ok: true, message: '' });
    expect(h.access.view('claude').problem).toBeNull();
    expect(h.stopped.at(-1)).toEqual({ agent: 'claude', kind: 'unavailable', message: 'Stopped because Claude Code was signed out.', messageSaid: { code: 'access.stopped_signed_out', values: { agent: 'Claude Code' } }, dropSession: true });
    expect(await h.access.signOutRequested('antigravity')).toEqual({ ok: true, message: '' });
    // Its program refused while a login is there: it is still signed in, and the page is told.
    h.logins.agy = true;
    h.scenario.agy = 'fail';
    const failed = await h.access.signOutRequested('antigravity');
    expect(failed).toMatchObject({ ok: false, message: expect.stringContaining('still signed in') });
    expect(h.calls.filter((c) => c.endsWith('board-agy-login sign-out'))).toHaveLength(2);
  });

  it('every message fits the agents report', () => {
    const h = harness();
    const access = h.access as unknown as { problemText(agent: string, label: string, outcome: unknown): string };
    for (const agent of AGENT_NAMES) {
      for (const outcome of [
        { kind: 'no-command' },
        { kind: 'missing' },
        { kind: 'failed', how: 'it did not finish within 30 s', signedIn: true },
        { kind: 'failed', how: 'it did not finish within 30 s', signedIn: null },
        { kind: 'failed', how: 'it exited with code 127', signedIn: null },
      ]) {
        const text = access.problemText(agent, ADAPTERS[agent].label, outcome);
        expect(text.length).toBeLessThanOrEqual(DETAIL_MAX);
        expect(text.endsWith('…')).toBe(false);
      }
    }
  });
});

describe('the choice on the wire', () => {
  it('a choice of hours: after the time-up sign-out the end is cleared and the choice kept; runs stay refused until a new period', async () => {
    const h = harness({ record: allAlways() }).begin();
    const end = h.clock.now() + 4 * HOUR;
    await h.setStay('claude', 4, end);
    h.clock.advance(4 * HOUR);
    await h.signedOut('claude');
    expect(h.access.view('claude')).toMatchObject({ staySignedIn: 4, signedInUntil: null, signedOutFor: new Date(end).toISOString() });
    expect(JSON.parse(fs.readFileSync(h.file, 'utf8')).agents.claude).toMatchObject({ staySignedIn: 4, signedInUntil: null, signedOutFor: new Date(end).toISOString() });
    const refused = `The time Claude Code stays signed in ended at ${new Date(end).toISOString()}, so the run was not started. Sign in again in Settings, Agent sign-in.`;
    expect(h.access.refusal('claude')).toBe(refused);
    // The hub learns of the sign-out and says that nothing is counted: still the time that was up.
    await h.setStay('claude', 4, null);
    expect(h.access.refusal('claude')).toBe(refused);
    // Nothing is left that a later sign-in could meet, and nothing runs again.
    h.clock.advance(100 * HOUR);
    await flush();
    expect(h.logouts('claude')).toBe(1);
    // A new period from the hub (a sign-in it saw): runs again.
    await h.setStay('claude', 4, h.clock.now() + 4 * HOUR);
    expect(h.access.refusal('claude')).toBeNull();
  });

  it('the runner starts the time itself when its check finds the agent signed in while nothing is counted, also without the hub, and reports at once', async () => {
    const h = harness({ record: allAlways(), signedIn: [] }).begin();
    await h.setStay('codex', 1, null); // chosen while signed out
    expect(h.access.refusal('codex')).toBeNull();
    // A check finds nothing signed in: nothing starts.
    h.checked({ codex: { signedIn: false } });
    expect(h.access.view('codex').signedInUntil).toBeNull();
    // Signed in over the server's shell; the hub cannot be reached. The next check sees it.
    h.logins.codex = true;
    const marks = h.marks;
    h.checked({ codex: { signedIn: true } });
    const started = h.clock.now() + HOUR;
    expect(h.access.view('codex')).toMatchObject({ signedInUntil: new Date(started).toISOString(), endByRunner: true });
    expect(h.marks).toBe(marks + 1);
    expect(h.log.events.find((e) => e.event === 'access.time-started')?.fields).toMatchObject({ agent: 'codex', hours: 1, by: 'runner' });
    expect(JSON.parse(fs.readFileSync(h.file, 'utf8')).agents.codex).toMatchObject({ staySignedIn: 1, signedInUntil: new Date(started).toISOString(), endByRunner: true });
    // Checked again: the time is not started again.
    h.clock.advance(10 * MINUTE);
    h.checked({ codex: { signedIn: true } });
    expect(h.access.view('codex').signedInUntil).toBe(new Date(started).toISOString());
    h.clock.advance(50 * MINUTE);
    await h.signedOut('codex');
    expect(h.logins.codex).toBe(false);
  });

  it('the hub\'s end replaces the one the runner started', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.setStay('claude', 4, null);
    h.checked({ claude: { signedIn: true } });
    expect(h.access.view('claude').endByRunner).toBe(true);
    h.clock.advance(MINUTE);
    const hubs = h.clock.now() + 4 * HOUR;
    await h.setStay('claude', 4, hubs);
    expect(h.access.view('claude')).toMatchObject({ signedInUntil: new Date(hubs).toISOString(), endByRunner: false });
  });

  it('"nothing is counted" from the hub keeps an end the runner started that the hub has not learned of, also across a restart', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.setStay('claude', 4, null);
    h.checked({ claude: { signedIn: true } });
    const own = h.access.view('claude').signedInUntil;
    // The hub answers after a reconnect, before it has the report: nothing counted there yet.
    await h.setStay('claude', 4, null);
    expect(h.access.view('claude').signedInUntil).toBe(own);
    await h.access.stop();
    const next = harness({ home: h.home, clock: h.clock }).begin();
    expect(next.access.view('claude')).toMatchObject({ signedInUntil: own, endByRunner: true });
    await next.setStay('claude', 4, null);
    expect(next.access.view('claude').signedInUntil).toBe(own);
    next.clock.advance(4 * HOUR);
    await next.signedOut('claude');
  });

  it('"nothing is counted" clears an end of the hub\'s (signed out before it), but never one that has passed and is not signed out yet', async () => {
    const h = harness({ record: allAlways(), scenario: { codex: 'fail' } }).begin();
    await h.setStay('claude', 4, h.clock.now() + 4 * HOUR);
    await h.setStay('claude', 4, null);
    expect(h.access.view('claude').signedInUntil).toBeNull();
    expect(h.access.refusal('claude')).toBeNull();
    // Codex: its end passed, its sign-out failed; the hub's "nothing counted" must not end the retries.
    await h.setStay('codex', 1, h.clock.now() - 1);
    await until(() => h.access.view('codex').problem, 5000, 'the failed sign-out');
    await h.setStay('codex', 1, null);
    expect(h.access.view('codex').signedInUntil).not.toBeNull();
    delete h.scenario.codex;
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.signOutRetryMs);
    await h.signedOut('codex');
    expect(h.access.view('codex').signedInUntil).toBeNull();
  });

  it('a check asked before the runner\'s own sign-out does not start a time; one after it does', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.setStay('claude', 1, h.clock.now() - 1);
    await h.signedOut('claude');
    h.access.noteReport(report({ claude: { signedIn: true } }), h.clock.monotonic() - 1);
    expect(h.access.view('claude').signedInUntil).toBeNull();
    h.clock.advance(1);
    h.checked({ claude: { signedIn: true } }); // signed in again over the shell
    expect(h.access.view('claude').signedInUntil).toBe(new Date(h.clock.now() + HOUR).toISOString());
    expect(h.access.refusal('claude')).toBeNull();
  });

  it('an agent whose CLI cannot say whether it is signed in (Antigravity) gets its time only from the hub', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.setStay('antigravity', 1, null);
    h.checked({ antigravity: { signedIn: null } });
    expect(h.access.view('antigravity').signedInUntil).toBeNull();
    await h.setStay('antigravity', 1, h.clock.now() + HOUR);
    expect(h.access.view('antigravity').signedInUntil).not.toBeNull();
  });

  it('"always" is no limit, and the runner starts nothing for it', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.setStay('claude', 'always', null);
    h.checked({ claude: { signedIn: true } });
    h.clock.advance(1000 * HOUR);
    await flush();
    expect(h.access.view('claude').signedInUntil).toBeNull();
    expect(h.calls).toEqual([]);
  });

  it('a choice other than always, 1, 4, 12 or 24 hours, or none, is refused', async () => {
    const h = harness({ record: allAlways() }).begin();
    expect(await h.access.handleTrigger({ type: 'access-set', agent: 'claude', signedInUntil: null })).toEqual({ ok: false, message: '"staySignedIn" must be "always", 1, 4, 12 or 24' });
    expect(await h.access.handleTrigger({ type: 'access-set', agent: 'claude', staySignedIn: 2, signedInUntil: null })).toMatchObject({ ok: false, message: expect.stringContaining('"staySignedIn"') });
    expect(await h.access.handleTrigger({ type: 'access-set', agent: 'claude', staySignedIn: '4', signedInUntil: null })).toMatchObject({ ok: false });
  });

  it('"Sign out now" with a choice of hours takes the end with the login; runs are not refused as time up afterwards', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.setStay('claude', 4, h.clock.now() + 4 * HOUR);
    expect(await h.access.signOutRequested('claude')).toEqual({ ok: true, message: '' });
    expect(h.access.view('claude')).toMatchObject({ staySignedIn: 4, signedInUntil: null, signedOutFor: null });
    expect(h.access.refusal('claude')).toBeNull();
  });
});

describe('a sign-in that finishes just before the end', () => {
  it('an end that passes within moments of it waits for the hub\'s new end, which keeps the login', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.setStay('claude', 4, h.clock.now() + 20_000);
    h.access.noteNewLogin('claude'); // the guided sign-in finished
    expect(h.access.view('claude').waitingForNewTime).toBe(true);
    h.clock.advance(20_000);
    await flush();
    expect(h.logouts('claude')).toBe(0);
    await h.setStay('claude', 4, h.clock.now() + 4 * HOUR); // the hub's new end, a moment later
    expect(h.access.view('claude').waitingForNewTime).toBe(false);
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.newPeriodGraceMs);
    await flush();
    expect(h.logouts('claude')).toBe(0);
    expect(h.access.refusal('claude')).toBeNull();
  });

  it('without the new end, the old one applies after 5 minutes', async () => {
    const h = harness({ record: allAlways() }).begin();
    const end = h.clock.now() + 10_000;
    await h.setStay('claude', 4, end);
    h.access.noteNewLogin('claude');
    h.clock.advance(10_000);
    // The same end again (the hub had not handled the sign-in yet) does not end the wait.
    await h.setStay('claude', 4, end);
    expect(h.access.view('claude').waitingForNewTime).toBe(true);
    // 5 minutes from the sign-in, which finished 10 s before the end.
    h.clock.advance(DEFAULT_ACCESS_TIMINGS.newPeriodGraceMs - 10_000 - 1);
    await flush();
    expect(h.logouts('claude')).toBe(0);
    h.clock.advance(1);
    await h.signedOut('claude');
    expect(h.log.has('access.no-new-time')).toBe(true);
  });

  it('a sign-in that finishes longer before the end changes nothing', async () => {
    const h = harness({ record: allAlways() }).begin();
    await h.setStay('claude', 4, h.clock.now() + 2 * MINUTE);
    h.access.noteNewLogin('claude');
    expect(h.access.view('claude').waitingForNewTime).toBe(false);
    h.clock.advance(2 * MINUTE);
    await h.signedOut('claude');
  });
});
