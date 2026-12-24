// Files and helpers shared by the tests of secrets, connecting a service and push addresses.

import fs from 'node:fs';
import path from 'node:path';
import { boardFiles } from './board.ts';

/** A board whose widgets declare secrets: a refresh script's, and a connect script's. */
export const SECRET_FILES = boardFiles({
  'widgets/weather/index.html': '<!doctype html><p>weather</p>',
  'widgets/weather/widget.json': JSON.stringify({ version: 1, title: 'Weather', refresh: { command: './refresh.mjs', every: '30m', secrets: ['WEATHER_API_KEY', 'SHARED_TOKEN'] } }),
  'widgets/strava/index.html': '<!doctype html><p>strava</p>',
  'widgets/strava/widget.json': JSON.stringify({
    version: 1,
    title: 'Strava',
    refresh: { command: './refresh.mjs', every: '1h', secrets: ['STRAVA_REFRESH_TOKEN'] },
    connect: { command: './connect.mjs', title: 'Connect Strava', secrets: ['STRAVA_CLIENT_ID', 'STRAVA_REFRESH_TOKEN', 'SHARED_TOKEN'] },
  }),
});

/** Every file under `dir`, and none of its sockets. */
export function allFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...allFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}
