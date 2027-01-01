// The stand-ins of copies.test.ts: `docker` as scripts/copies calls it, and scripts/backup. rclone's place is the
// folder `place` beside this machine's, whichever storage it is told, and age is stand-in-age. Every call of docker is
// a line of `calls`; one that it does not know fails loudly.

'use strict';
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

module.exports = (name, dir) => {
  const args = process.argv.slice(2);
  const faults = fs.existsSync(path.join(dir, 'faults')) ? fs.readFileSync(path.join(dir, 'faults'), 'utf8').split('\n') : [];
  const refuse = (text, code = 1) => {
    process.stderr.write(`${text}\n`);
    process.exit(code);
  };
  const answer = (text = '') => {
    fs.writeSync(1, text);
    process.exit(0);
  };

  if (name === 'backup') {
    if (faults.includes('backup-fails')) refuse('backup: the hub\'s data could not be backed up');
    // One each second, as the real one's folders are named; a test makes several.
    const counter = path.join(dir, 'backups');
    const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) + 1 : 0;
    fs.writeFileSync(counter, String(n));
    const stamp = new Date(Date.UTC(2026, 0, 1 + n, 3)).toISOString().replace(/\.\d+/, '').replace(/T(\d+):(\d+):(\d+)/, 'T$1$2$3');
    const [target] = args;
    fs.mkdirSync(path.join(target, stamp), { recursive: true });
    fs.mkdirSync(path.join(target, 'files/board-ws-ann-files'), { recursive: true });
    fs.symlinkSync('./files/of-ann', path.join(target, 'files/board-ws-ann-files/link'));
    fs.writeFileSync(path.join(target, stamp, 'board-hub-data.tar.gz'), `the hub's data ${n}`);
    fs.writeFileSync(path.join(target, stamp, 'SHA256SUMS'), `${crypto.createHash('sha256').update(`the hub's data ${n}`).digest('hex')}  board-hub-data.tar.gz\n`);
    if (faults.includes('backup-lacks')) process.stderr.write('Warning: not in this backup, or not whole (above is why): board-ws-ann-repo\n');
    answer('Backed up\n');
  }

  fs.appendFileSync(path.join(dir, 'calls'), `docker ${args.join(' ').replaceAll('\n', ' ')}\n`);
  const [a, b] = args;
  if (a === 'image' && b === 'inspect') answer('[]\n');
  if (a === 'volume' && b === 'ls') answer('board-hub-data\nboard-ws-ann-files\nboard-ws-ann-home\nsomething-else\n');
  if (a !== 'run') refuse(`fake docker: unknown call ${args.join(' ')}`, 64);

  const sources = Object.fromEntries(args.flatMap((arg, at) => (args[at - 1] === '--mount' ? [[/target=([^,]+)/.exec(arg)[1], /source=([^,]+)/.exec(arg)[1]]] : [])));
  for (const [target, source] of Object.entries(sources)) {
    if (!target.startsWith('/data/') && !fs.existsSync(source)) refuse(`docker: Error response from daemon: invalid mount config for type "bind": bind source path does not exist: ${source}`, 125);
  }
  const entry = args[args.indexOf('--entrypoint') + 1];
  if (args.includes('--entrypoint') && entry === 'stat') answer(`${process.getuid()}:${process.getgid()}\n`);
  if (args.at(-1).startsWith('du ')) {
    if ('/data/board-ws-ann-home' in sources || '/data/something-else' in sources) refuse('fake docker: that is none of a backup', 64);
    answer(faults.includes('full') ? '999999999999\n' : '12\n');
  }
  if (sources['/key']) {
    const { status } = spawnSync('python3', [path.join(__dirname, 'stand-in-age'), args.at(-1), '-j', 'batchpass'], { stdio: [0, 1, 2, fs.openSync(sources['/key'])], env: { ...process.env, AGE_PASSPHRASE_FD: '3' } });
    process.exit(status);
  }

  // rclone.
  const at = args.findIndex((arg) => arg.startsWith('rclone/rclone@sha256:')) + 1;
  if (at === 0) refuse(`fake docker: unknown call ${args.join(' ')}`, 64);
  const [command, ...rest] = args.slice(at);
  if (faults.includes('offline')) refuse('2026/12/31 03:00:00 NOTICE: no route to the storage\n');
  const files = rest.filter((arg) => /^(\/copy|\/place|place:)/.test(arg)).map((arg) => arg.replace(/^\/copy/, sources['/copy']).replace(/^\/place/, sources['/place']).replace(/^place:/, `${path.join(dir, 'place')}/`));
  const [from, to] = files;
  const names = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }).filter((file) => file.isFile()).map((file) => file.name) : []);
  if (command === 'copyto') {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    if (faults.includes('breaks')) fs.truncateSync(to, 10);
    answer();
  }
  if (command === 'check') {
    const file = rest[rest.indexOf('--include') + 1];
    if (!fs.readFileSync(path.join(from, file)).equals(fs.readFileSync(path.join(to, file)))) refuse('NOTICE: 1 differences found');
    answer();
  }
  if (!fs.existsSync(from) && ['cat', 'deletefile'].includes(command)) refuse(`ERROR : ${path.basename(from)}: object not found`);
  if (command === 'cat') answer(fs.readFileSync(from));
  if (command === 'rcat') {
    fs.writeFileSync(from, fs.readFileSync(0));
    answer();
  }
  if (command === 'deletefile') {
    fs.rmSync(from);
    answer();
  }
  if (command === 'lsf') answer(names(from).map((file) => `${file}\n`).join(''));
  if (command === 'lsjson') answer(JSON.stringify(names(from).map((file) => ({ Name: file, Size: fs.statSync(path.join(from, file)).size }))));
  refuse(`fake docker: unknown call ${args.join(' ')}`, 64);
};
