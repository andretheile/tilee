// What the image's build uses to put GitHub Copilot CLI into /opt/copilot and to check it, with
// Node, which the base image has. The server builds with Docker's
// classic builder, which cannot take a build step off the network (`RUN --network=none` needs
// BuildKit); so the guarantee does not rest on the network:
//
//   node build-check.mjs tree <folder>
//     prints the SHA-256 of the whole tree: every entry's path, kind and mode, and each file's
//     SHA-256 (a link's target), in a fixed order. The build compares it with the value recorded per
//     architecture (COPILOT_TREE_SHA256_*), the way the package's own checksum is recorded: the code
//     the CLI runs is then exactly the code its verified package unpacked when the value was
//     recorded, whatever the program did meanwhile.
//
//   node build-check.mjs offline [--any-exit] <output file> -- <command> [<argument> ...]
//     runs the command with its standard input, its output and errors into the file, at most 150
//     seconds, with every proxy variable pointing at a listener of this program on 127.0.0.1 and
//     only 127.0.0.1 and localhost excepted. Ends with 3, naming what was asked, when anything
//     connected to that listener (the program tried to reach something through the proxy, which
//     every request of its own that honours the proxy variables does); otherwise with the command's
//     code, or 0 with --any-exit. A connection that ignores the proxy variables is not seen: that is
//     what the tree's checksum is for.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const [mode, ...rest] = process.argv.slice(2);

function treeSum(root) {
  const lines = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      const rel = path.relative(root, full);
      const perm = (st.mode & 0o7777).toString(8);
      if (st.isSymbolicLink()) lines.push(`${rel}\0link\0${perm}\0${fs.readlinkSync(full)}`);
      else if (st.isDirectory()) {
        lines.push(`${rel}\0dir\0${perm}\0`);
        walk(full);
      } else if (st.isFile()) lines.push(`${rel}\0file\0${perm}\0${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}`);
      else lines.push(`${rel}\0other\0${perm}\0`);
    }
  };
  walk(root);
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
}

async function offline(args) {
  const anyExit = args[0] === '--any-exit';
  if (anyExit) args = args.slice(1);
  const [outFile, dashes, command, ...commandArgs] = args;
  if (!outFile || dashes !== '--' || !command) {
    console.error('build-check: offline [--any-exit] <output file> -- <command> [<argument> ...]');
    process.exit(2);
  }
  const asked = [];
  const server = net.createServer((socket) => {
    socket.once('data', (data) => asked.push(data.toString('latin1').split('\r\n')[0].slice(0, 200)));
    socket.on('error', () => {});
    setTimeout(() => socket.destroy(), 200);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const proxy = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env };
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) env[name] = proxy;
  for (const name of ['NO_PROXY', 'no_proxy']) env[name] = '127.0.0.1,localhost';
  const out = fs.openSync(outFile, 'w');
  const child = spawn(command, commandArgs, { env, stdio: ['inherit', out, out] });
  const timer = setTimeout(() => child.kill('SIGKILL'), 150_000);
  const code = await new Promise((resolve) => {
    child.on('error', (error) => {
      fs.writeSync(out, `build-check: ${command}: ${error.message}\n`);
      resolve(127);
    });
    child.on('close', (c, signal) => resolve(c ?? (signal ? 128 : 1)));
  });
  clearTimeout(timer);
  // A connection that is still on its way.
  await new Promise((r) => setTimeout(r, 300));
  server.close();
  if (asked.length) {
    console.error(`build-check: ${command} tried to reach the network (through the proxy): ${[...new Set(asked)].join('; ')}`);
    process.exit(3);
  }
  process.exit(anyExit ? 0 : code);
}

if (mode === 'tree' && rest.length === 1) console.log(treeSum(rest[0]));
else if (mode === 'offline') await offline(rest);
else {
  console.error('build-check: tree <folder> | offline [--any-exit] <output file> -- <command> [<argument> ...]');
  process.exit(2);
}
