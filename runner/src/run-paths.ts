// The paths a run may use through the runner's socket. The same
// list as the hub's runTokenMay (hub/src/auth.ts): the socket passes a run's
// request on to the hub only when the list for its kind of run names it, and answers everything
// else itself with 403 token_not_allowed, so that nothing else, least of all a path that needs no
// sign-in (pages, public links and their data and queries, push addresses, explore, the probe),
// ever reaches the hub with a run's token. hub/test/run-paths.test.ts compares the two lists.
// A routine's run is an assistant's here: the socket cannot tell the two apart, so it passes a
// routine's request for a widget another user shares on, and the hub refuses it.

/**
 * Every run (builder, assistant, routine):
 *   GET, HEAD, PUT  /api/data/:widget
 *   GET, HEAD       /api/check, /api/workspace/shares, /api/workspace/shared-with-me
 *   GET, HEAD, PUT  /api/now
 *   DELETE          /api/now/:widget
 *   GET, HEAD, POST /api/routines
 *   PATCH, DELETE   /api/routines/:id
 *   POST            /api/workspace/runs/:run/next   (bin/board suggest)
 *   POST            /api/workspace/projects/:name/settings/proposals   (bin/board project settings --propose;
 *                                                  the hub refuses a routine's run)
 * An assistant or routine run only:
 *   PUT, DELETE     /api/now-note                         (bin/board now note, now remove-note)
 *   POST            /api/workspace/runs/:run/suggestion
 *   POST            /api/workspace/runs/:run/tell        (bin/board tell)
 *   GET, HEAD       /api/workspace/arrange               (bin/board arrange)
 *   PUT             /api/workspace/runs/:run/arrange     (bin/board arrange --order; the hub refuses all
 *                                                        but the run of the routine that arranges the board)
 *   GET, HEAD, PUT  /api/shared/:owner/:widget/data       (bin/board data get/set @owner/name; a chat's only, the hub decides)
 * A builder run only:
 *   POST            /api/workspace/refresh/:widget
 *   GET, HEAD       /api/workspace/secrets
 *   GET, HEAD       /api/library, /api/library/:id
 *   POST            /api/library/check             (judging a prepared copy)
 *   POST            /api/workspace/runs/:run/offers (the offer cards of its answer)
 *   POST            /api/workspace/jobs/requests
 *   POST            /api/widgets/search
 */
export function runMayAsk(mode: 'builder' | 'assistant', method: string, pathname: string): boolean {
  const read = method === 'GET' || method === 'HEAD';
  if (/^\/api\/data\/[^/]+$/.test(pathname)) return read || method === 'PUT';
  if (pathname === '/api/check' || pathname === '/api/workspace/shares' || pathname === '/api/workspace/shared-with-me') return read;
  // Every run reads the assistant's tables; only a builder's run asks for one.
  if (pathname === '/api/db/assistant-grants') return read || (mode === 'builder' && method === 'POST');
  if (pathname === '/api/now') return read || method === 'PUT';
  if (pathname.startsWith('/api/now/')) return method === 'DELETE';
  if (pathname === '/api/now-note') return mode === 'assistant' && (method === 'PUT' || method === 'DELETE');
  if (pathname === '/api/routines') return read || method === 'POST';
  if (/^\/api\/routines\/[^/]+$/.test(pathname)) return method === 'PATCH' || method === 'DELETE';
  if (/^\/api\/workspace\/runs\/[^/]+\/suggestion$/.test(pathname)) return mode === 'assistant' && method === 'POST';
  // The next steps under the run's answer (bin/board suggest).
  if (/^\/api\/workspace\/runs\/[^/]+\/next$/.test(pathname)) return method === 'POST';
  if (/^\/api\/workspace\/projects\/[^/]+\/settings\/proposals$/.test(pathname)) return method === 'POST';
  // What an assistant's run sends to the person's channels on purpose.
  if (/^\/api\/workspace\/runs\/[^/]+\/tell$/.test(pathname)) return mode === 'assistant' && method === 'POST';
  // `bin/board arrange`, and `arrange --order` (the hub decides whose run may send it).
  if (pathname === '/api/workspace/arrange') return mode === 'assistant' && read;
  if (/^\/api\/workspace\/runs\/[^/]+\/arrange$/.test(pathname)) return mode === 'assistant' && method === 'PUT';
  // `bin/board file list` and `remove`; giving is the socket's own path.
  if (pathname === '/api/workspace/files') return read;
  if (/^\/api\/workspace\/files\/[^/]+$/.test(pathname)) return method === 'DELETE';
  if (/^\/api\/shared\/[^/]+\/[^/]+\/data$/.test(pathname)) return mode === 'assistant' && (read || method === 'PUT');
  if (mode !== 'builder') return false;
  if (/^\/api\/workspace\/refresh\/[^/]+$/.test(pathname)) return method === 'POST';
  if (pathname === '/api/workspace/secrets') return read;
  if (pathname === '/api/library/check') return method === 'POST';
  if (pathname === '/api/library' || /^\/api\/library\/[^/]+$/.test(pathname)) return read;
  if (/^\/api\/workspace\/runs\/[^/]+\/offers$/.test(pathname)) return method === 'POST';
  if (pathname === '/api/workspace/jobs/requests') return method === 'POST';
  if (pathname === '/api/widgets/search') return method === 'POST';
  return false;
}
