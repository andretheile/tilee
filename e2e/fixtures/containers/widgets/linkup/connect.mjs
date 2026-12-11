#!/usr/bin/env node
// Connect script of the test's Linkup widget (e2e/tests/containers.spec.ts), a made-up service: it
// shows an https link, takes the pasted code, and stores the token it "gets for it" through its
// output file. The token is made from the code, so that the test can tell that exactly the pasted
// value arrived; it never touches the network.
import fs from 'node:fs';
import readline from 'node:readline';

const say = (step) => process.stdout.write(`${JSON.stringify(step)}\n`);
say({ step: 'link', url: 'https://auth.linkup.example/authorize?client_id=e2e-client&response_type=code', note: 'Allow access, then paste the code it shows.' });
say({ step: 'need-code', label: 'The code Linkup shows' });
const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const code = String((await lines.next()).value ?? '').trim();
if (!code) {
  say({ step: 'done', ok: false, message: 'No code arrived.' });
  process.exit(1);
}
fs.appendFileSync(process.env.BOARD_SECRETS_OUT, `LINKUP_TOKEN=exchanged:${code}\n`);
say({ step: 'done', ok: true, message: 'Linkup is connected. The tile fills at its next refresh.' });
process.exit(0);
