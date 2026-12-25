// The paths a run's token may use (rules/run-paths.ts, runTokenMay), which the hub and the runner's
// socket both apply: every path that needs no sign-in is refused, so that no run reaches another user
// through the hub.

import { describe, expect, it } from 'vitest';
import { runTokenMay } from '@tilee/rules/run-paths';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'get', 'CONNECT'];
const MODES = ['builder', 'assistant', 'routine'] as const;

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
  // Apps with access: the MCP endpoint and the authorization server's endpoints for apps.
  '/api/mcp',
  '/api/oauth/token',
  '/api/oauth/register',
  '/api/oauth/revoke',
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

describe('the paths a run\'s token may use', () => {
  it('refuses every path that needs no sign-in, for every kind of run and method, near misses included', () => {
    for (const mode of MODES) {
      for (const method of METHODS) {
        for (const path of PUBLIC.flatMap((p) => [p, ...nearMisses(p)])) {
          expect(runTokenMay(mode, method, path), `${mode} ${method} ${path}`).toBe(false);
        }
      }
    }
  });

  it('a run may still use what bin/board asks for its kind', () => {
    expect(runTokenMay('assistant', 'PUT', '/api/data/todo')).toBe(true);
    expect(runTokenMay('assistant', 'POST', '/api/workspace/runs/run_1/suggestion')).toBe(true);
    // "Undo that" is for a chat with the assistant; a routine's and a builder's run undo nothing.
    expect(MODES.map((mode) => runTokenMay(mode, 'POST', '/api/workspace/runs/run_1/undo'))).toEqual([false, true, false]);
    expect(runTokenMay('assistant', 'GET', '/api/workspace/runs/run_1/undo')).toBe(false);
    for (const mode of MODES) for (const path of ['/api/widgets/todo/contents', '/api/widgets/todo/contents/undo', '/api/shared/ann/todo/contents/undo']) expect(runTokenMay(mode, 'POST', path)).toBe(false);
    // Contents are proposed by an assistant, a routine's too; what becomes of them is asked and said by the person's page alone.
    expect(MODES.map((mode) => runTokenMay(mode, 'POST', '/api/workspace/runs/run_1/propose'))).toEqual([false, true, true]);
    for (const mode of MODES) {
      expect(runTokenMay(mode, 'GET', '/api/workspace/runs/run_1/propose')).toBe(false);
      for (const path of ['/api/proposed', '/api/proposed/1', '/api/proposed/1/take', '/api/proposed/1/undo', '/api/proposed/1/close']) {
        for (const method of ['GET', 'POST']) expect(runTokenMay(mode, method, path), `${mode} ${method} ${path}`).toBe(false);
      }
    }
    expect(runTokenMay('assistant', 'POST', '/api/workspace/refresh/todo')).toBe(false);
    expect(runTokenMay('builder', 'POST', '/api/workspace/refresh/todo')).toBe(true);
    expect(runTokenMay('builder', 'GET', '/api/workspace/secrets')).toBe(true);
    expect(runTokenMay('builder', 'POST', '/api/workspace/runs/run_1/suggestion')).toBe(false);
    // Settings are proposed by who answers its user in a chat; no run changes one, answers for the user or reads what they are asked.
    for (const [method, path] of [['GET', '/api/workspace/settings'], ['POST', '/api/workspace/runs/run_1/settings'], ['POST', '/api/routines/r_1/change']] as const) {
      expect(MODES.map((mode) => runTokenMay(mode, method, path)), path).toEqual([true, true, false]);
    }
    for (const mode of MODES) {
      for (const [method, path] of [
        ['GET', '/api/chat/settings'], ['POST', '/api/chat/settings/run_1'], ['DELETE', '/api/routines/r_1/change'], ['PUT', '/api/me'], ['PUT', '/api/agents/models'],
        ['PATCH', '/api/account'], ['PATCH', '/api/channels/telegram'], ['PATCH', '/api/channels/mail'], ['PATCH', '/api/channels/device'], ['GET', '/api/secrets'], ['PUT', '/api/secrets/WEATHER_KEY'],
      ] as const) expect(runTokenMay(mode, method, path), `${mode} ${method} ${path}`).toBe(false);
    }
    // The builder searches before it builds; the assistant does not.
    expect(runTokenMay('builder', 'POST', '/api/widgets/search')).toBe(true);
    expect(runTokenMay('assistant', 'POST', '/api/widgets/search')).toBe(false);
    // The builder alone writes looks, and hears first what the board would show of one.
    expect(MODES.map((mode) => ['GET', 'POST', 'PUT'].map((method) => runTokenMay(mode, method, '/api/workspace/look')))).toEqual([[false, true, false], [false, false, false], [false, false, false]]);
    // An assistant's run reads the summary of the board and sends an order (the hub decides whose); a
    // builder's does neither, and no run takes the person's own order back.
    // The rules of what must fit: read by the assistant's runs, proposed in a chat, and never touched otherwise.
    expect(MODES.map((mode) => ['GET', 'POST', 'PATCH', 'DELETE'].map((method) => runTokenMay(mode, method, '/api/rules')))).toEqual([[false, false, false, false], [true, true, false, false], [true, false, false, false]]);
    for (const mode of MODES) for (const method of METHODS) expect(runTokenMay(mode, method, '/api/rules/f_abcdefgh'), `${mode} ${method}`).toBe(false);
    // Questions to other people: an assistant's or a routine's run reads them and prepares one; nothing that sends is ever its own.
    for (const path of ['/api/workspace/asks', '/api/workspace/asks/people/todo', '/api/workspace/asks/people/ann/todo']) expect(MODES.map((mode) => ['GET', 'POST', 'PUT', 'DELETE'].map((method) => runTokenMay(mode, method, path))), path).toEqual([[false, false, false, false], [true, false, false, false], [true, false, false, false]]);
    expect(MODES.map((mode) => runTokenMay(mode, 'POST', '/api/workspace/runs/run_1/asks'))).toEqual([false, true, true]);
    for (const mode of MODES) for (const method of METHODS) for (const path of ['/api/asks', '/api/asks/ann/todo/people', '/api/asks/as_1/answer', '/api/asks/as_1/again', '/api/asks/prepared/pa_1/send', '/api/asks/prepared/pa_1', '/api/me/ask-stops', '/api/workspace/runs/run_1/asks/pa_1']) expect(runTokenMay(mode, method, path), `${mode} ${method} ${path}`).toBe(false);
    expect(runTokenMay('assistant', 'GET', '/api/workspace/arrange')).toBe(true);
    expect(runTokenMay('assistant', 'PUT', '/api/workspace/runs/run_1/arrange')).toBe(true);
    expect(runTokenMay('assistant', 'PUT', '/api/workspace/arrange')).toBe(false);
    expect(runTokenMay('builder', 'GET', '/api/workspace/arrange')).toBe(false);
    expect(runTokenMay('builder', 'PUT', '/api/workspace/runs/run_1/arrange')).toBe(false);
    for (const mode of MODES) expect(runTokenMay(mode, 'DELETE', '/api/arranged')).toBe(false);
    // Every run reads Today (bin/board now: the entries and the tiles' lines); none says a tile's lines.
    for (const mode of MODES) {
      expect(runTokenMay(mode, 'GET', '/api/now')).toBe(true);
      for (const method of ['PUT', 'POST', 'DELETE']) {
        for (const path of ['/api/now-lines', '/api/now-lines/dismiss', '/api/tile-lines/todo']) expect(runTokenMay(mode, method, path), `${mode} ${method} ${path}`).toBe(false);
      }
    }
  });
});
