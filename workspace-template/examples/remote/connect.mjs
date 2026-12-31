#!/usr/bin/env node
// Connect script of the example tile: the sign-in for a service that takes a public client with PKCE, which has an id and
// no secret. examples/connect/connect.mjs is the one for a service that wants a secret, and says how such a script talks
// to the runner.
//
// It keeps both tokens, so that the first action finds one, and the services' names of what the tile may do there (SCOPE)
// are as few as its actions need.

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

// Settings of the service. (Tests point EXAMPLE_SERVICE_URL at a stand-in; a real tile has two constants.)
const AUTHORIZE_URL = 'https://auth.example.com/oauth/authorize';
const AUTH_URL = process.env.EXAMPLE_SERVICE_URL ?? 'https://auth.example.com';
// As the person registered it at the service. Nothing answers there: they copy the address their browser ends at.
const REDIRECT_URI = 'http://127.0.0.1:8080/callback';
const SCOPE = 'player:read player:change';

const BOARD_CLI = fileURLToPath(new URL('../../bin/board', import.meta.url));
const say = (step) => process.stdout.write(`${JSON.stringify(step)}\n`);
const fail = (message) => {
  say({ step: 'done', ok: false, message });
  process.exit(1);
};
const input = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();

const clientId = process.env.EXAMPLE_CLIENT_ID;
if (!clientId) fail('Enter EXAMPLE_CLIENT_ID in Settings, Keys and passwords first, then press Connect again.');

const verifier = randomBytes(48).toString('base64url');
const state = randomBytes(16).toString('base64url');
const authorize = new URL(AUTHORIZE_URL);
authorize.search = new URLSearchParams({
  client_id: clientId,
  response_type: 'code',
  redirect_uri: REDIRECT_URI,
  scope: SCOPE,
  state,
  code_challenge_method: 'S256',
  code_challenge: createHash('sha256').update(verifier).digest('base64url'),
}).toString();
say({ step: 'link', url: authorize.href, note: 'Sign in to Example Music and allow it. Your browser then ends at a page that does not open: copy its whole address.' });

say({ step: 'need-code', label: 'The address of the page that did not open' });
let code = null;
try {
  const back = new URL(String((await input.next()).value ?? '').trim());
  if (back.searchParams.get('state') !== state) fail('That address belongs to another sign-in. Press Connect again.');
  code = back.searchParams.get('code');
} catch {
  fail('That was not the whole address. It starts with http://127.0.0.1. Press Connect again.');
}
if (!code) fail('Example Music did not allow it. Press Connect to try again.');

try {
  const res = await fetch(`${AUTH_URL}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) fail(`Example Music did not accept the sign-in (${res.status}). Press Connect to try again.`);
  const token = await res.json();
  for (const [name, value] of [['EXAMPLE_REFRESH_TOKEN', token.refresh_token], ['EXAMPLE_ACCESS_TOKEN', token.access_token]]) {
    if (typeof value !== 'string') fail('Example Music answered without a token.');
    execFileSync(process.execPath, [BOARD_CLI, 'secret', 'update', name], { input: value, stdio: ['pipe', 'ignore', 'inherit'] });
  }
} catch (err) {
  if (err.status !== undefined) fail('The sign-in worked, but bin/board could not store the tokens. Press Connect to try again.');
  fail(`Could not reach Example Music (${err.name === 'TimeoutError' ? 'no answer' : 'network error'}). Press Connect to try again.`);
}
say({ step: 'done', ok: true, message: 'Connected to Example Music.' });
