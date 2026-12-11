// A session id comes from a CLI's output and goes back to it as an argument, so it is checked
// before it is kept or passed back.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRun } from '../src/agent-run.ts';
import type { Adapter, RunParser } from '../src/agents/types.ts';
import { checkedSessionId, SessionStore } from '../src/sessions.ts';
import { RUNNER_DIR, cleanupTmp, tmpDir } from './helpers.ts';

afterEach(() => cleanupTmp());

describe('a session id from a CLI\'s output is checked before it is kept or passed back', () => {
  it('one that could be read as an option, or holds anything but letters, digits, "_", ".", ":" and "-", is never kept', () => {
    const store = new SessionStore(path.join(tmpDir('sessions-'), 'sessions.json'));
    for (const good of ['ses_0f3a9c2b1d4eAbCdEfGhIjKlMn', '3f1c0a52-7d3e-4f43-9f3b-2c7d9a1b2c3d']) {
      store.set('c1', 'opencode', good);
      expect(store.get('c1', 'opencode')).toBe(good);
    }
    for (const bad of ['--share', '-x', 'a b', 'a/b', '', 'x'.repeat(129)]) expect(() => store.set('c1', 'claude', bad), bad).toThrow(/another form/);
    // One written into the file by someone else is not given back.
    fs.writeFileSync(store.file, JSON.stringify({ version: 1, conversations: { c2: { updatedAt: '', agents: { antigravity: '--dangerously-skip-permissions' } } } }));
    expect(new SessionStore(store.file).get('c2', 'antigravity')).toBeNull();
  });
});

describe('the session id checked in every run: a chat\'s and a check\'s rounds', () => {
  /** A CLI that prints the session id it is told to, and a parser that takes it as the CLI's own. */
  const adapter = (printed: string, given: Array<string | null>): Adapter =>
    ({
      name: 'claude',
      label: 'Stand-in',
      invocation(_prompt: string, sessionId: string | null) {
        given.push(sessionId);
        return { command: process.execPath, args: ['-e', `console.log(${JSON.stringify(JSON.stringify({ session: printed }))})`], stdin: null };
      },
      parser(): RunParser {
        let sessionId: string | null = null;
        return {
          get sessionId() {
            return sessionId;
          },
          model: null,
          finished: true,
          producedOutput: true,
          feed(line: string) {
            sessionId = (JSON.parse(line) as { session: string }).session;
            return [];
          },
          result: () => ({ ok: true, text: 'done', error: null }),
        };
      },
    }) as unknown as Adapter;

  it('an id the CLI printed is given back only in its form; one it was handed is passed on only in its form', async () => {
    for (const [printed, expected] of [['3f1c0a52-7d3e-4f43-9f3b-2c7d9a1b2c3d', '3f1c0a52-7d3e-4f43-9f3b-2c7d9a1b2c3d'], ['--dangerously-skip-permissions', null], ['a b', null]] as const) {
      const given: Array<string | null> = [];
      const outcome = await new AgentRun({ adapter: adapter(printed, given), prompt: 'x', sessionId: '--resume-me', cwd: tmpDir(), env: process.env, onEvent: () => {} }).done;
      expect(outcome.sessionId, printed).toBe(expected);
      expect(given, printed).toEqual([null]);
    }
    expect(checkedSessionId('ses_0f3a9c2b1d4eAbCdEfGhIjKlMn')).toBe('ses_0f3a9c2b1d4eAbCdEfGhIjKlMn');
    // The check takes the next round's id through the same gate.
    expect(fs.readFileSync(path.join(RUNNER_DIR, 'src', 'check.ts'), 'utf8')).toContain('session = checkedSessionId(run.outcome?.sessionId) ?? session;');
  });
});
