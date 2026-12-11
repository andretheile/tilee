#!/usr/bin/env node
// Refresh script of the test's Weekly widget (e2e/tests/containers.spec.ts): adds the week after the
// last one to the workspace's database (as `script`, which acts as board_rw), then touches the
// widget's data so that the widget asks again.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

execFileSync('psql', ['-v', 'ON_ERROR_STOP=1', '-qc', 'insert into weekly (week, km) select max(week) + 7, 40 + count(*) from weekly'], { stdio: ['ignore', 'inherit', 'inherit'] });
const cli = fileURLToPath(new URL('../../bin/board', import.meta.url));
execFileSync(process.execPath, [cli, 'data', 'set', 'weekly', '-'], { input: JSON.stringify({ touched: new Date().toISOString() }), stdio: ['pipe', 'inherit', 'inherit'] });
