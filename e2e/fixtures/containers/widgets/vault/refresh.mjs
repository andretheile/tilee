#!/usr/bin/env node
// Refresh script of the test's Vault widget (e2e/tests/containers.spec.ts). It declares VAULT_KEY and
// stores what the test needs to know about its environment without any value in it: a SHA-256
// fingerprint of VAULT_KEY, the names of all variables, the fingerprints of all values, and the user
// it runs as.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const fingerprint = (value) => createHash('sha256').update(value).digest('hex');
const key = process.env.VAULT_KEY;
const data = {
  fingerprint: key === undefined ? null : fingerprint(key),
  names: Object.keys(process.env).sort(),
  values: Object.values(process.env).map((v) => fingerprint(v ?? '')).sort(),
  user: execFileSync('id', ['-un'], { encoding: 'utf8' }).trim(),
  at: new Date().toISOString(),
};
const cli = fileURLToPath(new URL('../../bin/board', import.meta.url));
execFileSync(process.execPath, [cli, 'data', 'set', 'vault', '-'], { input: JSON.stringify(data), stdio: ['pipe', 'inherit', 'inherit'] });
