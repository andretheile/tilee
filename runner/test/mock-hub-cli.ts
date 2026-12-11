// Runs the mock hub as a server, for trying the workspace image without the real hub:
//
//   node runner/test/mock-hub-cli.ts            (Node 22.18+ runs TypeScript directly)
//
// HOST (default 127.0.0.1) and PORT (default 4400) choose the address. MOCK_USERS=a,b creates
// users and prints their workspace tokens. MOCK_PUBLIC_ORIGIN and MOCK_WIDGET_ORIGIN are the hub's
// public names for the probes of "Check". One log line per request on stdout.
//
// Test helpers beside the hub's routes:
//   POST /mock/users            { "handle" }        -> { "token" } (replaces the user's token)
//   GET  /mock/state/<user>                         -> what the hub has received, sign-ins and chat included
//   POST /mock/trigger/<user>   { "type", ... }     -> the runner's answer
//   POST /mock/session/<user>                       -> a session cookie for the session routes
//   POST /mock/db-query/<user>  { "sql", "params", "limits" } -> the runner's answer to a widget's query
//   POST /mock/db-info/<user>                       -> the runner's answer to db-info
//   POST /mock/agents/<user>/assume-signed-in { "agent" } -> the hub treats that agent as signed in,
//                                                      whatever the runner reports (a real CLI without
//                                                      a login, against a stand-in of its vendor)
//
// drive-mock-hub.ts plays the page against it: guided sign-in, a builder and an assistant run at once,
// then a layout edit.

import { MockHub } from './mock-hub.ts';

const hub = new MockHub({
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 4400),
  log: (line) => console.log(`${new Date().toISOString()} ${line}`),
  ...(process.env.MOCK_PUBLIC_ORIGIN ? { publicOrigin: process.env.MOCK_PUBLIC_ORIGIN } : {}),
  ...(process.env.MOCK_WIDGET_ORIGIN ? { widgetOrigin: process.env.MOCK_WIDGET_ORIGIN } : {}),
});
const url = await hub.listen();
console.log(`${new Date().toISOString()} mock hub listening on ${url}`);
for (const handle of (process.env.MOCK_USERS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
  console.log(`${new Date().toISOString()} token for ${handle}: ${hub.issueToken(handle)}`);
}

const stop = () => {
  void hub.close().finally(() => process.exit(0));
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
