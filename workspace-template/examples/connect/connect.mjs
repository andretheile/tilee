#!/usr/bin/env node
// Connect script of an example widget: the pattern for a service that needs a one-time sign-in in
// the browser (OAuth). Example Fitness is made up; copy this folder to widgets/<name>/ and change
// the settings below for a real service.
//
// The runner starts it only when the user picks it in the tile's menu, never on a schedule. It
// talks to the runner in lines of JSON on standard output, and nothing else may go there:
//   { "step": "link", "url": "https://...", "note": "..." }   the page opens this address in a new tab
//   { "step": "need-code", "label": "..." }                   the next line on stdin is what the user pasted
//   { "step": "done", "ok": true, "message": "..." }          finished
// It gets the secrets that "connect.secrets" in widget.json declares in its environment: here the
// app's client id and secret, which the user entered on the board page. It stores the refresh token
// it receives with `bin/board secret update`, which takes effect when the script ends with 0. It
// never prints a secret, on stdout or stderr.

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

// Settings of the service. (Tests point EXAMPLE_SERVICE_URL at a stand-in; a real widget has a constant.)
const AUTHORIZE_URL = 'https://auth.example.com/oauth/authorize';
const API_URL = process.env.EXAMPLE_SERVICE_URL ?? 'https://api.example.com';
const REDIRECT_URI = 'https://auth.example.com/oauth/show-code'; // where the service shows the code
const SCOPE = 'activity:read';

const BOARD_CLI = fileURLToPath(new URL('../../bin/board', import.meta.url));
const say = (step) => process.stdout.write(`${JSON.stringify(step)}\n`);
const fail = (message) => {
  say({ step: 'done', ok: false, message });
  process.exit(1);
};
const input = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();

const clientId = process.env.EXAMPLE_CLIENT_ID;
const clientSecret = process.env.EXAMPLE_CLIENT_SECRET;
if (!clientId || !clientSecret) fail('Enter EXAMPLE_CLIENT_ID and EXAMPLE_CLIENT_SECRET in Settings, Keys and passwords first, then press Connect again.');

// 1. The user signs in on the service's own site and agrees.
const state = randomUUID();
const authorize = new URL(AUTHORIZE_URL);
authorize.search = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: REDIRECT_URI, scope: SCOPE, state }).toString();
say({ step: 'link', url: authorize.href, note: 'Sign in to Example Fitness and allow read access. It then shows a code.' });

// 2. The code it shows comes back through the page, encrypted for the runner, as one line.
say({ step: 'need-code', label: 'The code Example Fitness shows' });
let code = String((await input.next()).value ?? '').trim();
if (/^https:\/\//.test(code)) {
  // Some services send the browser to an address with ?code=...&state=...: take the code from it.
  const back = new URL(code);
  if (back.searchParams.get('state') !== state) fail('That address belongs to another sign-in. Press Connect again.');
  code = back.searchParams.get('code') ?? '';
}
if (!code) fail('No code arrived. Press Connect again.');

// 3. The code becomes a refresh token, which only this widget's scripts get.
try {
  const res = await fetch(`${API_URL}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: clientId, client_secret: clientSecret }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) fail(`Example Fitness did not accept the code (${res.status}). Press Connect to try again.`);
  const token = await res.json();
  if (typeof token.refresh_token !== 'string') fail('Example Fitness answered without a refresh token.');
  execFileSync(process.execPath, [BOARD_CLI, 'secret', 'update', 'EXAMPLE_REFRESH_TOKEN'], { input: token.refresh_token, stdio: ['pipe', 'ignore', 'inherit'] });
} catch (err) {
  if (err.status !== undefined) fail('The sign-in worked, but bin/board could not store the token. Press Connect to try again.');
  fail(`Could not reach Example Fitness (${err.name === 'TimeoutError' ? 'no answer' : 'network error'}). Press Connect to try again.`);
}
say({ step: 'done', ok: true, message: 'Connected to Example Fitness. The tile fills at its next refresh.' });
