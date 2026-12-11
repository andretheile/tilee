#!/usr/bin/env node
// A job of the test's Filer widget: writes 6 MB into the file space.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';

console.log(JSON.stringify({ progress: 0.5, note: 'Writing' }));
fs.writeFileSync('/files/fill.bin', randomBytes(6 * 1024 * 1024));
console.log(JSON.stringify({ done: true, message: 'Wrote 6 MB into /files.' }));
