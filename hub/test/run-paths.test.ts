// The runner's socket passes a run's request on to the hub only for the paths its kind of run may
// use. Its list (runner/src/run-paths.ts, runMayAsk) must be the hub's (src/auth.ts, runTokenMay)
// everywhere, and both must refuse every path that needs no sign-in, so that no run reaches another
// user through the hub.

import { describe, expect, it } from 'vitest';
import { runMayAsk } from '../../runner/src/run-paths.ts';
import { runTokenMay } from '../src/auth.ts';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'get', 'CONNECT'];
const MODES = ['builder', 'assistant'] as const;

/** Every path that needs no sign-in, and so no run may ever use. */
const PUBLIC = [
  '/api/health',
  '/api/explore',
  '/api/pages/ann',
  '/api/pages/ann/events',
  '/api/pages/ann/data/todo',
  '/api/pages/ann/queries/todo/latest',
  '/api/public/pl_0123456789abcdef',
  '/api/public/pl_0123456789abcdef/events',
  '/api/public/pl_0123456789abcdef/data',
  '/api/public/pl_0123456789abcdef/queries/latest',
  '/api/push/pa_0123456789abcdef',
  '/api/push/pa_0123456789abcdef/extra',
  '/api/probe/pr_0123456789abcdef',
  '/api/invites/abc',
  '/api/password-resets/abc',
  '/api/session',
];

/** Each path either side names, with its parameters filled in, and the hub's other routes. */
const NAMED = [
  '/api/data/todo', '/api/data/@ann/todo', '/api/check', '/api/workspace/shares', '/api/workspace/shared-with-me',
  '/api/db/assistant-grants',
  '/api/now', '/api/now/todo', '/api/now/@ann/todo', '/api/routines', '/api/routines/rt_1', '/api/routines/rt_1/run',
  '/api/workspace/runs/run_1/suggestion', '/api/workspace/refresh/todo', '/api/workspace/secrets', '/api/library', '/api/library/lib_1',
  '/api/workspace/jobs/requests', '/api/widgets/search', '/api/workspace/projects/coach/settings/proposals',
  '/api/workspace/arrange', '/api/workspace/runs/run_1/arrange', '/api/arranged',
];
const OTHERS = [
  '/api/agents', '/api/agents/claude/check', '/api/agents/active', '/api/assets', '/api/board', '/api/chat', '/api/chat/messages', '/api/db',
  '/api/db/assistant-grants/plans', '/api/db/assistant-grants/plans/approve', '/api/db/assistant-grants/plans/decline', '/api/kept', '/api/kept/remove',
  '/api/kept/verify', '/api/workspace/assistant-grants', '/api/workspace/assistant-answers/a1', '/api/workspace/kept-answers/k1',
  '/api/events', '/api/history', '/api/history/restore', '/api/jobs', '/api/jobs/j1/stop', '/api/jobs/j1/put-away', '/api/jobs/requests/r1/start', '/api/layout',
  '/api/lists', '/api/me', '/api/me/page', '/api/queries/todo/latest', '/api/secrets', '/api/secrets/KEY', '/api/shared',
  '/api/shared/ann/todo/data', '/api/shared/ann/todo/queries/q', '/api/shares', '/api/shares/todo', '/api/shares/todo/public-link',
  '/api/push-addresses', '/api/widgets/todo/push-address', '/api/widgets/todo/connect', '/api/widgets/todo/jobs/j/start', '/api/theme',
  '/api/widgets/todo/history', '/api/widgets/todo/history/restore',
  '/api/workspace', '/api/workspace/agent-access', '/api/workspace/agents', '/api/workspace/checks/ck_1', '/api/workspace/history',
  '/api/workspace/jobs/j1/events', '/api/workspace/logins/l1/steps', '/api/workspace/refresh-status', '/api/workspace/runs/run_1/events',
  '/api/workspace/snapshot/draft', '/api/workspace/triggers', '/api/workspace/triggers/t1/result', '/api/workspace/usage',
];

/** Near misses of every path above: a trailing slash, a longer path, encoded characters, a query. */
function nearMisses(path: string): string[] {
  const last = path.lastIndexOf('/');
  return [
    `${path}/`, `${path}/x`, `${path}//`, `${path}?x=1`, `${path}#x`, `${path}%2F`, `${path}%2fx`, `${path}/..`, `${path}/.`,
    path.toUpperCase(), `${path.slice(0, last)}/%2e%2e${path.slice(last)}`, path.replace('/api/', '/api//'), path.replace('/api/', '/API/'),
    `${path.slice(0, last + 1)}%${path.slice(last + 1)}`, `${path}\u0000`, ` ${path}`, path.replace(/\//g, '\\'),
  ];
}

const ALL = [...new Set([...PUBLIC, ...NAMED, ...OTHERS].flatMap((p) => [p, ...nearMisses(p)]))];

describe('the runner\'s list of paths for a run is the hub\'s', () => {
  it('agrees with runTokenMay for every kind of run, method and path', () => {
    const differing: string[] = [];
    for (const mode of MODES) {
      for (const method of METHODS) {
        for (const path of ALL) {
          if (runMayAsk(mode, method, path) !== runTokenMay(mode, method, path)) differing.push(`${mode} ${method} ${JSON.stringify(path)}`);
        }
      }
    }
    expect(differing).toEqual([]);
    expect(ALL.length).toBeGreaterThan(1000);
  });

  it('both refuse every path that needs no sign-in, for every kind of run and method, near misses included', () => {
    for (const mode of MODES) {
      for (const method of METHODS) {
        for (const path of PUBLIC.flatMap((p) => [p, ...nearMisses(p)])) {
          expect(runMayAsk(mode, method, path), `${mode} ${method} ${path}`).toBe(false);
          expect(runTokenMay(mode, method, path), `${mode} ${method} ${path}`).toBe(false);
        }
      }
    }
  });

  it('a run may still use what bin/board asks for its kind', () => {
    expect(runMayAsk('assistant', 'PUT', '/api/data/todo')).toBe(true);
    expect(runMayAsk('assistant', 'POST', '/api/workspace/runs/run_1/suggestion')).toBe(true);
    expect(runMayAsk('assistant', 'POST', '/api/workspace/refresh/todo')).toBe(false);
    expect(runMayAsk('builder', 'POST', '/api/workspace/refresh/todo')).toBe(true);
    expect(runMayAsk('builder', 'GET', '/api/workspace/secrets')).toBe(true);
    expect(runMayAsk('builder', 'POST', '/api/workspace/runs/run_1/suggestion')).toBe(false);
    // The builder searches before it builds; the assistant does not.
    expect(runMayAsk('builder', 'POST', '/api/widgets/search')).toBe(true);
    expect(runMayAsk('assistant', 'POST', '/api/widgets/search')).toBe(false);
    // An assistant's run reads the summary of the board and sends an order (the hub decides whose); a
    // builder's does neither, and no run takes the person's own order back.
    expect(runMayAsk('assistant', 'GET', '/api/workspace/arrange')).toBe(true);
    expect(runMayAsk('assistant', 'PUT', '/api/workspace/runs/run_1/arrange')).toBe(true);
    expect(runMayAsk('assistant', 'PUT', '/api/workspace/arrange')).toBe(false);
    expect(runMayAsk('builder', 'GET', '/api/workspace/arrange')).toBe(false);
    expect(runMayAsk('builder', 'PUT', '/api/workspace/runs/run_1/arrange')).toBe(false);
    for (const mode of MODES) expect(runMayAsk(mode, 'DELETE', '/api/arranged')).toBe(false);
    // Every run reads Today (bin/board now: the entries and the tiles' lines); none says a tile's lines.
    for (const mode of MODES) {
      expect(runMayAsk(mode, 'GET', '/api/now')).toBe(true);
      for (const method of ['PUT', 'POST', 'DELETE']) {
        for (const path of ['/api/now-lines', '/api/now-lines/dismiss', '/api/tile-lines/todo']) expect(runMayAsk(mode, method, path), `${mode} ${method} ${path}`).toBe(false);
      }
    }
  });
});
