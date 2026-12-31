#!/usr/bin/env node
// What the buttons of the example tile do: the pattern for a tile that changes something at a service. Example Music is made
// up; copy this folder to widgets/<name>/ and change it for a real service.
//
// The runner starts it anew for each action and gives it one line of JSON on standard input, with the values that
// widget.json names, each of its kind or null:
//   { "action": "volume", "input": { "percent": 40 } }
// What it prints on standard output is the answer that board.run() gives the page: one JSON value, or nothing (null).
// Exit non-zero for what went wrong by itself; what the person can mend is an answer, such as { "signIn": true }.
//
// It has 10 seconds, the hosts and the secrets of "actions" in widget.json, and nothing to keep: no file, no database.

import { execFileSync } from 'node:child_process';
import { json } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

// Settings of the service. (Tests point EXAMPLE_SERVICE_URL at a stand-in; a real tile has two constants.)
const API_URL = process.env.EXAMPLE_SERVICE_URL ?? 'https://api.example.com';
const AUTH_URL = process.env.EXAMPLE_SERVICE_URL ?? 'https://auth.example.com';

const { EXAMPLE_CLIENT_ID: clientId, EXAMPLE_REFRESH_TOKEN: refreshToken } = process.env;
let accessToken = process.env.EXAMPLE_ACCESS_TOKEN;

const BOARD_CLI = fileURLToPath(new URL('../../bin/board', import.meta.url));
const keep = (name, value) => execFileSync(process.execPath, [BOARD_CLI, 'secret', 'update', name], { input: value, stdio: ['pipe', 'ignore', 'inherit'] });

/** The person has to sign in: the page says so. */
class SignIn extends Error {}

/** A new access token for the refresh token. Both are kept for the next action, also when this one fails. */
async function renew() {
  if (!clientId || !refreshToken) throw new SignIn();
  const res = await fetch(`${AUTH_URL}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }),
    signal: AbortSignal.timeout(4000),
  });
  if (res.status === 400 || res.status === 401) throw new SignIn();
  if (!res.ok) throw new Error(`Example Music answered ${res.status} to the sign-in`);
  const token = await res.json();
  accessToken = token.access_token;
  keep('EXAMPLE_ACCESS_TOKEN', accessToken);
  if (typeof token.refresh_token === 'string' && token.refresh_token !== refreshToken) keep('EXAMPLE_REFRESH_TOKEN', token.refresh_token);
}

/** Calls the service with the access token of the last action, and with a new one when it takes that no more. */
async function call(method, path, body) {
  if (!accessToken) await renew();
  const ask = () =>
    fetch(`${API_URL}${path}`, {
      method,
      headers: { authorization: `Bearer ${accessToken}`, ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
  let res = await ask();
  if (res.status === 401) {
    await renew();
    res = await ask();
  }
  if (res.status === 204) return null;
  // Too many calls: the page waits that long before it asks again.
  if (res.status === 429) return { waitSeconds: Number(res.headers.get('retry-after')) || 60 };
  if (!res.ok) throw new Error(`Example Music answered ${res.status} to ${method} ${path.split('?')[0]}`);
  return res.json();
}

const SKIPS = { next: '/v1/player/next', previous: '/v1/player/previous' };
const actions = {
  /** Only what the page shows, never the service's whole answer. */
  async now() {
    const player = await call('GET', '/v1/player');
    if (!player || player.waitSeconds) return player;
    return { playing: player.playing === true, title: String(player.track?.title ?? ''), by: String(player.track?.artist ?? ''), volume: Number(player.volume) || 0, speaker: player.speaker?.id ?? null };
  },
  async speakers() {
    const list = await call('GET', '/v1/speakers');
    return list.waitSeconds ? list : list.speakers.slice(0, 20).map(({ id, name }) => ({ id, name }));
  },
  play({ what }) {
    if (what === 'play' || what === 'pause') return call('PUT', '/v1/player', { playing: what === 'play' });
    if (!Object.hasOwn(SKIPS, what ?? '')) throw new Error('"what" is play, pause, next or previous');
    return call('POST', SKIPS[what]);
  },
  volume: ({ percent }) => call('PUT', '/v1/player', { volume: Math.min(100, Math.max(0, Math.round(percent ?? 0))) }),
  // A value from the page goes into a body, or into an address with encodeURIComponent.
  speaker: ({ id }) => call('PUT', '/v1/player', { speaker: id }),
};

try {
  const { action, input } = await json(process.stdin);
  if (!Object.hasOwn(actions, action)) throw new Error(`no action "${action}"`);
  console.log(JSON.stringify((await actions[action](input)) ?? null));
} catch (err) {
  if (err instanceof SignIn) console.log(JSON.stringify({ signIn: true }));
  else {
    // For you, in bin/board check. Never a token or an answer of the service in it.
    console.error(err.name === 'TimeoutError' ? 'Example Music did not answer in time' : err.message);
    process.exit(1);
  }
}
