#!/usr/bin/env node
// Refresh script of the test's Filer widget: writes a small file into the file space and records
// that it ran.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = new Date().toISOString();
fs.writeFileSync('/files/filer.txt', `ran at ${at}\n`);
const cli = fileURLToPath(new URL('../../bin/board', import.meta.url));
execFileSync(process.execPath, [cli, 'data', 'set', 'filer', '-'], { input: JSON.stringify({ ran: at }), stdio: ['pipe', 'inherit', 'inherit'] });
