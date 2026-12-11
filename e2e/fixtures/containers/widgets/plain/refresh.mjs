#!/usr/bin/env node
// Refresh script of the test's Plain widget: records that it ran, and whether it was told that the
// workspace is over its allowance.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../bin/board', import.meta.url));
const data = { ran: new Date().toISOString(), over: process.env.BOARD_OVER_ALLOWANCE === '1' };
execFileSync(process.execPath, [cli, 'data', 'set', 'plain', '-'], { input: JSON.stringify(data), stdio: ['pipe', 'inherit', 'inherit'] });
