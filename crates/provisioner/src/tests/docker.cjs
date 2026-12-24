#!/usr/bin/env node
// The stand-in for Docker of the scripts' tests, behind a door at which a test can hold a call or have it fail.
// A test links this file into a folder of its own, where also the stand-in keeps its machine.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const folder = path.dirname(process.argv[1]);
const call = process.argv.slice(2).join(' ');
const isMeantBy = (name) => {
  try {
    return call.startsWith(fs.readFileSync(path.join(folder, name), 'utf8'));
  } catch {
    return false;
  }
};

if (isMeantBy('fails')) {
  console.error('Error response from daemon: stand-in failure');
  process.exit(1);
}
// Once this call was made, the next one that is meant is held.
if (isMeantBy('after')) fs.rmSync(path.join(folder, 'after'));
else if (isMeantBy('holds') && !fs.existsSync(path.join(folder, 'after'))) {
  fs.writeFileSync(path.join(folder, 'held'), '');
  while (fs.existsSync(path.join(folder, 'holds'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
require('../../../../e2e/scripts/support/fake-docker.cjs');
