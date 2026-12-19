// What an app the person let in (apps with access, mcp-api.ts) may reach of the board's API, decided
// here and nowhere else. Its tools reach the board through the shell's own routes (mcp-act.ts), and
// auth.ts asks this module about every such call.
//
// An app may do at most what the person's assistant may do in a chat: a path is open to it only when
// it is listed below AND runTokenMay('assistant', …) opens it to an assistant's run token
// (rules/run-paths.ts). So no change there can widen what an app may, and a path added here that an
// assistant's run may not use stays closed. The list, with the scope each needs:
//
//   GET     /api/data/:widget                    board:read
//   PUT     /api/data/:widget                    board:write
//   GET     /api/shared/:owner/:widget/data      board:read
//   PUT     /api/shared/:owner/:widget/data      board:write   (the share's `edit`, as for a person)
//   GET     /api/workspace/shares                board:read
//   GET     /api/workspace/shared-with-me        board:read
//   GET     /api/now                             board:read
//   PUT     /api/now                             board:write
//   DELETE  /api/now/<name or @owner/name>       board:write
//   PUT, DELETE /api/now-note                    board:write
//   GET     /api/routines                        board:read
//   POST    /api/routines                        board:write   (a proposal; never an approval)
//
// Never: changing or deleting a routine, lists, shares, public links, secrets, sign-ins, push
// addresses, the builder, uploads, files, the database, anything of /api/workspace/ but the two
// views. Messaging the assistant (board:assistant) is no path of this list: mcp-tools.ts hands it to
// the chat itself.
//
// Rule R. The hub cannot tell a vendor's app from one of the board's own agent runs that uses the
// same vendor account and therefore the same app. While runs of the account are going (or a
// "Check"), an app's call must therefore also be one that every running run's kind may make
// (heldByRuns), so that no run gets past its own run token through the app. api.ts adds the same for
// writing a shared tile of the person's own (runTokenMayWriteShared), and mcp-tools.ts refuses
// messages to the assistant while any run is going. While a run or a "Check" of a page account the
// person manages is going, every call of the person's apps is held, whatever it is (managedRunGoing in
// auth.ts, and mcp-tools.ts before a tool starts): that workspace is usually signed in with the same
// vendor account, and a page account's run may do nothing on its manager's board.

import { runTokenMay, type RunTokenKind } from '@tilee/rules/run-paths';
import type { AppScope } from './shared/types.ts';

/** A widget's name in a path: one segment. */
const DATA_PATH = /^\/api\/data\/[^/]+$/;
/** The data of a widget another user shares: `/api/shared/:owner/:widget/data`. */
const SHARED_DATA_PATH = /^\/api\/shared\/[^/]+\/[^/]+\/data$/;
/** An entry of Today: a widget's name, or a reference `@owner/name`, encoded or not. */
const NOW_ENTRY_PATH = /^\/api\/now\/(?:[^/]+|@[^/]+\/[^/]+)$/;

/** Whether the list above names `method` on `pathname`. */
function listed(method: string, pathname: string): boolean {
  if (DATA_PATH.test(pathname) || SHARED_DATA_PATH.test(pathname)) return method === 'GET' || method === 'PUT';
  if (pathname === '/api/workspace/shares' || pathname === '/api/workspace/shared-with-me') return method === 'GET';
  if (pathname === '/api/now') return method === 'GET' || method === 'PUT';
  if (NOW_ENTRY_PATH.test(pathname)) return method === 'DELETE';
  if (pathname === '/api/now-note') return method === 'PUT' || method === 'DELETE';
  if (pathname === '/api/routines') return method === 'GET' || method === 'POST';
  return false;
}

/** Whether an app's call may use `method` on `pathname`: listed here, and open to an assistant's run. */
export function mcpMay(method: string, pathname: string): boolean {
  return listed(method, pathname) && runTokenMay('assistant', method, pathname);
}

/** The scope a call needs: reading needs `board:read`, anything else `board:write`. */
export function mcpScopeFor(method: string, _pathname: string): AppScope {
  return method === 'GET' || method === 'HEAD' ? 'board:read' : 'board:write';
}

/** Rule R: the kind of the first running run (or check) that may not make this call, or null when every one may. */
export function heldByRuns(kinds: readonly RunTokenKind[], method: string, pathname: string): RunTokenKind | null {
  for (const kind of kinds) if (!runTokenMay(kind, method, pathname)) return kind;
  return null;
}
