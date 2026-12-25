// The methods and paths a run token may use, by the kind of run. The hub refuses every other request
// with a run's token with 403 `token_not_allowed` (crates/kit/src/access.rs), the runner's socket answers
// everything else itself with the same, so that nothing else, least of all a path that needs no
// sign-in (pages, public links and their data and queries, push addresses, explore, the probe), ever
// reaches the hub with a run's token (runner/src/board-socket.ts), and the runner's stand-in hub
// holds its tests to it (runner/test/mock-hub.ts).
//
// A routine's run is an assistant's at the runner's socket: the socket cannot tell the two apart, so
// it asks as `assistant` and passes a routine's request for a widget another user shares on, and the
// hub refuses it.

/** A run's kind: its conversation, or `routine` for a routine's run. */
export type RunTokenKind = 'builder' | 'assistant' | 'routine';

/**
 * Whether a run of `kind` may use `method` on `pathname`. A path listed here may still need more
 * where it is answered (whose run, which widget, the share's right).
 *
 * Every run (builder, assistant, routine):
 *   GET, HEAD, PUT  /api/data/:widget          its user's own widgets; a shared one see runTokenMayWriteShared (hub)
 *   GET, HEAD       /api/check
 *   GET, HEAD       /api/workspace/shares
 *   GET, HEAD       /api/workspace/shared-with-me
 *   GET, HEAD       /api/db/assistant-grants    the assistant's tables (POST: a builder's run asks for one)
 *   GET, HEAD, PUT  /api/now
 *   DELETE          /api/now/:widget            a name, or a reference @owner/name
 *   GET, HEAD, POST /api/routines               what a token creates is a proposal
 *   PATCH, DELETE   /api/routines/:id
 *   POST            /api/workspace/runs/:run/next   its own run's next steps (bin/board suggest)
 *   POST            /api/workspace/projects/:name/settings/proposals   a value it proposes for a project's
 *                                               setting (bin/board project settings --propose;
 *                                               a routine's and a check's are refused)
 *   GET, HEAD       /api/workspace/files        what was given to the person (bin/board file list)
 *   DELETE          /api/workspace/files/:id    (bin/board file remove); giving is the runner's own path
 * An assistant or routine run only:
 *   PUT, DELETE     /api/now-note                         the assistant's note at the top of Today
 *   GET, HEAD       /api/rules                            the person's rules and what does not fit (bin/board rule list)
 *   POST            /api/workspace/runs/:run/suggestion   its own run
 *   POST            /api/workspace/runs/:run/tell         its own run, to the person's channels (bin/board tell)
 *   GET, HEAD       /api/workspace/asks                   the questions its user sees, and those prepared for
 *                                                         them (bin/board ask list, show)
 *   GET, HEAD       /api/workspace/asks/people/:widget, …/people/:owner/:widget   whom its user may ask about a
 *                                                         tile (bin/board ask people)
 *   POST            /api/workspace/runs/:run/asks         its own run prepares a question (bin/board ask), which
 *                                                         its user sends or not; no run ever reaches /api/asks
 *   GET, HEAD       /api/workspace/arrange                the summary of the person's board (bin/board arrange)
 *   PUT             /api/workspace/runs/:run/arrange      its own run, the day's order of the board
 *                                                         (refused to all but the arranging routine's)
 *   POST            /api/workspace/runs/:run/propose      its own run, new contents for a tile that wait for the
 *                                                         person's yes (bin/board data propose; a
 *                                                         routine's for the person's own tiles only)
 * An assistant's run in a chat, and a builder's (no routine's):
 *   GET, HEAD       /api/workspace/settings               the settings it may ask its user to change, as they stand
 *                                                         (bin/board settings)
 *   POST            /api/workspace/runs/:run/settings     its own run asks its user to change some, asks for a key
 *                                                         by its name, or hands over a page of the settings
 *                                                         (bin/board settings set, key, open); it changes nothing
 *   POST            /api/routines/:id/change              a change of an approved routine, which goes on as it is
 *                                                         until its user takes that over (bin/board routine change)
 * An assistant's run in a chat only (no routine's):
 *   GET, HEAD, PUT  /api/shared/:owner/:widget/data       a widget another user shares with its
 *                                                         user; writing needs the share's `edit`
 *   GET, HEAD       /api/workspace/shown-notes            the notes others show its user (bin/board notes show @…);
 *                                                         refused to all but the board's own chat
 *   POST            /api/workspace/runs/:run/undo         its own run, the last change its user's assistant made
 *                                                         to a widget's data (bin/board data undo)
 *   POST            /api/rules                            proposes a rule (bin/board rule add), which the person
 *                                                         watches or not; none is ever switched or deleted by a run
 * A builder run only:
 *   POST            /api/workspace/refresh/:widget
 *   GET, HEAD       /api/workspace/secrets      the names, never values
 *   POST            /api/library/check          the check of a prepared copy
 *   GET, HEAD       /api/library, /api/library/:id   the widget library
 *   POST            /api/workspace/runs/:run/offers  its own run's offer cards
 *   POST            /api/workspace/jobs/requests      asks the user to start a job; that starts nothing
 *   POST            /api/widgets/search         the user's own widgets and the library's entries that fit a request
 *   POST            /api/workspace/look         what the board would show of a look the run is writing; stores nothing
 *
 * Never, for any run: the runner's own paths (snapshots, history, refresh status, agents, agent
 * access, the trigger stream and its answers, sign-in and connect steps, run events, the report of
 * the secrets), and nothing that needs a session: no run sets or deletes a secret, starts a connect
 * script, or makes or reads a push address.
 */
export function runTokenMay(kind: RunTokenKind, method: string, pathname: string): boolean {
  const read = method === 'GET' || method === 'HEAD';
  const mode = kind === 'routine' ? 'assistant' : kind;
  if (/^\/api\/data\/[^/]+$/.test(pathname)) return read || method === 'PUT';
  if (pathname === '/api/check' || pathname === '/api/workspace/shares' || pathname === '/api/workspace/shared-with-me') return read;
  if (pathname === '/api/db/assistant-grants') return read || (mode === 'builder' && method === 'POST');
  if (pathname === '/api/now') return read || method === 'PUT';
  if (pathname.startsWith('/api/now/')) return method === 'DELETE';
  if (pathname === '/api/now-note') return mode === 'assistant' && (method === 'PUT' || method === 'DELETE');
  if (pathname === '/api/rules') return mode === 'assistant' && (read || (kind === 'assistant' && method === 'POST'));
  if (pathname === '/api/routines') return read || method === 'POST';
  if (/^\/api\/routines\/[^/]+$/.test(pathname)) return method === 'PATCH' || method === 'DELETE';
  if (/^\/api\/workspace\/runs\/[^/]+\/suggestion$/.test(pathname)) return mode === 'assistant' && method === 'POST';
  if (/^\/api\/workspace\/runs\/[^/]+\/next$/.test(pathname)) return method === 'POST';
  if (/^\/api\/workspace\/projects\/[^/]+\/settings\/proposals$/.test(pathname)) return method === 'POST';
  if (/^\/api\/workspace\/runs\/[^/]+\/tell$/.test(pathname)) return mode === 'assistant' && method === 'POST';
  if (pathname === '/api/workspace/asks' || /^\/api\/workspace\/asks\/people\/[^/]+(\/[^/]+)?$/.test(pathname)) return mode === 'assistant' && read;
  if (/^\/api\/workspace\/runs\/[^/]+\/asks$/.test(pathname)) return mode === 'assistant' && method === 'POST';
  if (/^\/api\/workspace\/runs\/[^/]+\/propose$/.test(pathname)) return mode === 'assistant' && method === 'POST';
  if (pathname === '/api/workspace/arrange') return mode === 'assistant' && read;
  if (/^\/api\/workspace\/runs\/[^/]+\/arrange$/.test(pathname)) return mode === 'assistant' && method === 'PUT';
  if (pathname === '/api/workspace/files') return read;
  if (/^\/api\/workspace\/files\/[^/]+$/.test(pathname)) return method === 'DELETE';
  if (/^\/api\/shared\/[^/]+\/[^/]+\/data$/.test(pathname)) return kind === 'assistant' && (read || method === 'PUT');
  if (pathname === '/api/workspace/settings') return kind !== 'routine' && read;
  if (/^\/api\/workspace\/runs\/[^/]+\/settings$/.test(pathname) || /^\/api\/routines\/[^/]+\/change$/.test(pathname)) return kind !== 'routine' && method === 'POST';
  if (pathname === '/api/workspace/shown-notes') return kind === 'assistant' && read;
  if (/^\/api\/workspace\/runs\/[^/]+\/undo$/.test(pathname)) return kind === 'assistant' && method === 'POST';
  if (mode !== 'builder') return false;
  if (/^\/api\/workspace\/refresh\/[^/]+$/.test(pathname)) return method === 'POST';
  if (pathname === '/api/workspace/secrets') return read;
  if (pathname === '/api/library/check') return method === 'POST';
  if (pathname === '/api/library' || /^\/api\/library\/[^/]+$/.test(pathname)) return read;
  if (/^\/api\/workspace\/runs\/[^/]+\/offers$/.test(pathname)) return method === 'POST';
  if (pathname === '/api/workspace/jobs/requests') return method === 'POST';
  if (pathname === '/api/widgets/search') return method === 'POST';
  if (pathname === '/api/workspace/look') return method === 'POST';
  return false;
}
