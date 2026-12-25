#!/usr/bin/env node
// Refresh script of the example widget (see connect.mjs next to it). It runs on its schedule, without
// a model, with the secrets that "refresh.secrets" in widget.json declares in its environment.
//
// The pattern: trade the refresh token for a short-lived access token, store a new refresh token at
// once when the service hands one out (it replaces the old one when this run ends, also if it fails), fetch
// the data, store what the widget shows. Secrets go into request bodies and headers, never into an
// address, a file or the output: an error says what failed, not with which value.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Settings of the service. (Tests point EXAMPLE_SERVICE_URL at a stand-in; a real widget has a constant.)
const API_URL = process.env.EXAMPLE_SERVICE_URL ?? 'https://api.example.com';
const DAYS = 7;

const WIDGET = path.basename(path.dirname(fileURLToPath(import.meta.url)));
const BOARD_CLI = fileURLToPath(new URL('../../bin/board', import.meta.url));
const board = (args, input) => execFileSync(process.execPath, [BOARD_CLI, ...args], { input, stdio: ['pipe', 'ignore', 'inherit'] });

const { EXAMPLE_CLIENT_ID: clientId, EXAMPLE_CLIENT_SECRET: clientSecret, EXAMPLE_REFRESH_TOKEN: refreshToken } = process.env;

try {
  if (!clientId || !clientSecret) throw new Error('EXAMPLE_CLIENT_ID and EXAMPLE_CLIENT_SECRET are not set: the user enters them in Settings, Keys and passwords');
  if (!refreshToken) throw new Error('not connected yet: press Connect on the tile');

  const tokenRes = await fetch(`${API_URL}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret }),
    signal: AbortSignal.timeout(20000),
  });
  if (tokenRes.status === 400 || tokenRes.status === 401) throw new Error('Example Fitness no longer accepts the sign-in: press Connect on the tile again');
  if (!tokenRes.ok) throw new Error(`Example Fitness answered ${tokenRes.status}`);
  const token = await tokenRes.json();
  // Many services replace the refresh token on every use; the old one stops working.
  if (typeof token.refresh_token === 'string' && token.refresh_token !== refreshToken) board(['secret', 'update', 'EXAMPLE_REFRESH_TOKEN'], token.refresh_token);

  const res = await fetch(`${API_URL}/v1/activities?days=${DAYS}`, { headers: { authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Example Fitness answered ${res.status} for the activities`);
  const raw = await res.json();
  const days = (Array.isArray(raw.activities) ? raw.activities : []).slice(0, 50).map((a) => ({ date: String(a.date).slice(0, 10), minutes: Number(a.minutes) || 0, kind: String(a.kind ?? '') }));
  board(['data', 'set', WIDGET, '-'], JSON.stringify({ updatedAt: new Date().toISOString(), days }));
} catch (err) {
  // Leave the stored data alone: the widget keeps showing the last good week.
  console.error(`${WIDGET} refresh failed: ${err.status ? 'bin/board could not store the data (see above)' : err.message}`);
  process.exit(1);
}
