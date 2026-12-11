#!/usr/bin/env node
// Refresh script of the test's Linkup widget (e2e/tests/containers.spec.ts): a fingerprint of the
// token its connect script stored, never the token.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const token = process.env.LINKUP_TOKEN;
const data = { fingerprint: token === undefined ? null : createHash('sha256').update(token).digest('hex'), at: new Date().toISOString() };
const cli = fileURLToPath(new URL('../../bin/board', import.meta.url));
execFileSync(process.execPath, [cli, 'data', 'set', 'linkup', '-'], { input: JSON.stringify(data), stdio: ['pipe', 'inherit', 'inherit'] });
