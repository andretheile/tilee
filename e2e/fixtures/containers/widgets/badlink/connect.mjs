#!/usr/bin/env node
// Connect script of the test's Badlink widget (e2e/tests/containers.spec.ts): its link is plain
// http, which must never be shown. Then it waits, so that whoever ends the connection has to stop it.
process.stdout.write(`${JSON.stringify({ step: 'link', url: 'http://auth.linkup.example/authorize?client_id=e2e-client', note: 'Open this.' })}\n`);
process.stdout.write(`${JSON.stringify({ step: 'need-code', label: 'The code' })}\n`);
process.stdin.resume();
