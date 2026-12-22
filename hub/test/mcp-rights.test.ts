// What an app the person let in may reach of the board's API (mcp-rights.ts): never more than an
// assistant's run in a chat, exactly the list of the file's header, the scope each path needs, and
// Rule R, what a call may do while runs of the account are going (the table of the plan, 3.4).

import { describe, expect, it } from 'vitest';
import { runTokenMay, type RunTokenKind } from '@tilee/rules/run-paths';
import { heldByRuns, mcpMay, mcpScopeFor } from '../src/mcp-rights.ts';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'get', 'put', 'CONNECT'];

/** Every path the hub has that a run or an app could aim at, and more. */
const PATHS = [
  '/api/data/todo',
  '/api/shared/bob/shop/data',
  '/api/shared/bob/shop',
  '/api/shared',
  '/api/workspace/shares',
  '/api/workspace/shared-with-me',
  '/api/workspace/shown-notes',
  '/api/shown-notes',
  '/api/shown-notes/ann',
  '/api/notes/show',
  '/api/notes/shown',
  '/api/workspace/secrets',
  '/api/workspace/files',
  '/api/workspace/files/f1',
  '/api/workspace/arrange',
  '/api/workspace/runs/run_12345678/suggestion',
  '/api/workspace/runs/run_12345678/tell',
  '/api/workspace/runs/run_12345678/next',
  '/api/workspace/runs/run_12345678/arrange',
  '/api/workspace/refresh/todo',
  '/api/workspace/triggers',
  '/api/workspace/snapshot/draft',
  '/api/workspace/projects/p/settings/proposals',
  '/api/workspace/jobs/requests',
  '/api/check',
  '/api/db/assistant-grants',
  '/api/now',
  '/api/now/todo',
  '/api/now/@bob/shop',
  '/api/now/%40bob%2Fshop',
  '/api/now-note',
  '/api/now-lines',
  '/api/routines',
  '/api/routines/r1',
  '/api/routines/r1/run',
  '/api/shares',
  '/api/shares/todo',
  '/api/shares/todo/public-link',
  '/api/lists',
  '/api/secrets',
  '/api/chat',
  '/api/chat/messages',
  '/api/me',
  '/api/session',
  '/api/push',
  '/api/push/pa_0123456789abcdef',
  '/api/library',
  '/api/library/check',
  '/api/widgets/search',
  '/api/uploads',
  '/api/files',
  '/api/mcp',
  '/api/oauth/token',
  '/api/oauth/grants',
  '/api/health',
  '/api/board',
];

/** Near misses of a path: a trailing slash, a longer path, encoded characters, case, a query. */
function nearMisses(path: string): string[] {
  const last = path.lastIndexOf('/');
  return [
    `${path}/`, `${path}/x`, `${path}//`, `${path}?x=1`, `${path}#x`, `${path}%2F`, `${path}%2fx`, `${path}/..`, `${path}/.`,
    path.toUpperCase(), `${path.slice(0, last)}/%2e%2e${path.slice(last)}`, path.replace('/api/', '/api//'), path.replace('/api/', '/API/'),
    `${path}\u0000`, ` ${path}`, path.replace(/\//g, '\\'),
  ];
}

const ALL = PATHS.flatMap((p) => [p, ...nearMisses(p)]);

describe('what an app may reach', () => {
  it('is never more than an assistant\'s run in a chat may, for every method and path, near misses included', () => {
    for (const method of METHODS) {
      for (const path of ALL) {
        if (mcpMay(method, path)) expect(runTokenMay('assistant', method, path), `${method} ${path}`).toBe(true);
      }
    }
  });

  it('is exactly the list of mcp-rights.ts', () => {
    const open: string[] = [];
    for (const method of METHODS) for (const path of PATHS) if (mcpMay(method, path)) open.push(`${method} ${path}`);
    expect(open.sort()).toEqual(
      [
        'GET /api/data/todo',
        'PUT /api/data/todo',
        'GET /api/shared/bob/shop/data',
        'PUT /api/shared/bob/shop/data',
        'GET /api/workspace/shares',
        'GET /api/workspace/shared-with-me',
        'GET /api/now',
        'PUT /api/now',
        'DELETE /api/now/todo',
        'DELETE /api/now/@bob/shop',
        'DELETE /api/now/%40bob%2Fshop',
        'PUT /api/now-note',
        'DELETE /api/now-note',
        'GET /api/routines',
        'POST /api/routines',
      ].sort(),
    );
    // Of the near misses, only those that are still one widget's data or one entry of Today, as the
    // routes read them; never a path of something else.
    for (const method of METHODS) {
      for (const path of ALL.filter((p) => !PATHS.includes(p))) {
        if (!mcpMay(method, path)) continue;
        expect(/^\/api\/(?:data\/[^/]+|shared\/[^/]+\/[^/]+\/data|now\/[^/]+(?:\/[^/]+)?)$/.test(path), `${method} ${path}`).toBe(true);
      }
    }
  });

  it('never reaches what only a person, the builder or the runner does', () => {
    for (const [method, path] of [
      ['PATCH', '/api/routines/r1'],
      ['DELETE', '/api/routines/r1'],
      ['POST', '/api/routines/r1/run'],
      ['GET', '/api/workspace/secrets'],
      ['POST', '/api/workspace/runs/run_12345678/tell'],
      ['POST', '/api/workspace/runs/run_12345678/suggestion'],
      ['GET', '/api/workspace/arrange'],
      ['GET', '/api/workspace/files'],
      ['GET', '/api/check'],
      ['GET', '/api/db/assistant-grants'],
      ['HEAD', '/api/data/todo'],
      ['PUT', '/api/shares/todo'],
      ['GET', '/api/shares'],
      ['POST', '/api/chat/messages'],
      ['GET', '/api/secrets'],
      ['POST', '/api/notes/show'],
      ['GET', '/api/shown-notes'],
      ['PUT', '/api/shown-notes/ann'],
      ['GET', '/api/workspace/shown-notes'],
    ] as const) {
      expect(mcpMay(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it('needs board:read to read and board:write to change', () => {
    expect(mcpScopeFor('GET', '/api/data/todo')).toBe('board:read');
    expect(mcpScopeFor('GET', '/api/routines')).toBe('board:read');
    for (const [method, path] of [
      ['PUT', '/api/data/todo'],
      ['PUT', '/api/shared/bob/shop/data'],
      ['PUT', '/api/now'],
      ['DELETE', '/api/now/todo'],
      ['PUT', '/api/now-note'],
      ['DELETE', '/api/now-note'],
      ['POST', '/api/routines'],
    ] as const) {
      expect(mcpScopeFor(method, path), `${method} ${path}`).toBe('board:write');
    }
  });
});

describe('Rule R: while runs of the account are going', () => {
  const held = (kinds: RunTokenKind[], method: string, path: string) => heldByRuns(kinds, method, path);

  it('nothing is held while no run is going', () => {
    for (const method of METHODS) for (const path of ALL) if (mcpMay(method, path)) expect(held([], method, path)).toBeNull();
  });

  it('holds what the running run\'s kind may not do, by the table', () => {
    // Own tile read and write (a shared one see api.ts), Today, routines, the two views: allowed under every kind.
    for (const kind of ['builder', 'assistant', 'routine'] as const) {
      for (const [method, path] of [
        ['GET', '/api/data/todo'],
        ['PUT', '/api/data/todo'],
        ['GET', '/api/now'],
        ['PUT', '/api/now'],
        ['DELETE', '/api/now/todo'],
        ['DELETE', '/api/now/@bob/shop'],
        ['GET', '/api/routines'],
        ['POST', '/api/routines'],
        ['GET', '/api/workspace/shares'],
        ['GET', '/api/workspace/shared-with-me'],
      ] as const) {
        expect(held([kind], method, path), `${kind} ${method} ${path}`).toBeNull();
      }
    }
    // A tile another user shares: only an assistant's run in a chat may.
    for (const method of ['GET', 'PUT']) {
      expect(held(['builder'], method, '/api/shared/bob/shop/data')).toBe('builder');
      expect(held(['assistant'], method, '/api/shared/bob/shop/data')).toBeNull();
      expect(held(['routine'], method, '/api/shared/bob/shop/data')).toBe('routine');
    }
    // The note at the top of Today: not while the builder runs.
    for (const method of ['PUT', 'DELETE']) {
      expect(held(['builder'], method, '/api/now-note')).toBe('builder');
      expect(held(['assistant'], method, '/api/now-note')).toBeNull();
      expect(held(['routine'], method, '/api/now-note')).toBeNull();
    }
  });

  it('names the first of several runs that holds it', () => {
    expect(held(['assistant', 'routine', 'builder'], 'GET', '/api/shared/bob/shop/data')).toBe('routine');
    expect(held(['assistant', 'routine', 'builder'], 'PUT', '/api/now-note')).toBe('builder');
    expect(held(['assistant', 'routine'], 'PUT', '/api/data/todo')).toBeNull();
  });
});
