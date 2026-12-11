#!/usr/bin/env node
// A short job of the test's Weekly widget: counts the weeks in the database, with progress on the
// way, and says which user it ran as.
import { execFileSync } from 'node:child_process';

const say = (event) => console.log(JSON.stringify(event));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
say({ progress: 0.25, note: 'Looking' });
await pause(3000);
const weeks = execFileSync('psql', ['-tAc', 'select count(*) from weekly'], { encoding: 'utf8' }).trim();
say({ progress: 0.75, note: `Found ${weeks}` });
await pause(3000);
say({ done: true, message: `Counted ${weeks} weeks as ${execFileSync('id', ['-un'], { encoding: 'utf8' }).trim()}.` });
