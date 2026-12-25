// The runner in Rust in a workspace's container, with the image's users and programs, but without Docker: what
// the container's own tests start (crates/workspace/tests/machine). Its network is its own, too; the server's
// address leads out of it by a door that this file holds open.

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../../api/support/folders.ts';
import { built } from '../../api/support/trial.ts';
import { STAND_INS } from './alone.ts';
import { SERVER } from './mail-server.ts';
import { HOST } from './out-there.ts';
import { endOf, Failed, linesOf, run } from './program.ts';
import { waitFor } from './wait.ts';
import type { Running, Setting } from './workspace.ts';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const MACHINE = path.join(ROOT, 'crates/workspace/tests/machine');
/** The rights of root that the start needs, and those of the volumes' preparation (scripts/add-workspace). */
const [START, PREPARE] = [',+setuid,+setgid,+net_admin', ',+chown,+dac_override,+fowner,+fsetid'];

/** The image's search path, on which each agent's program is the one that stands for it. */
const PATH = '/opt/board/shim:/opt/fake-cli:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
/** Where the image says that the database and the file space are. */
const IMAGES = { PGHOST: '/run/board/db', PGDATABASE: 'board', PGREQUIREPEER: 'db', BOARD_FILES: '/files' };

/** An address out there in a container's network, whose port of mail servers leads to the one of a test. */
const MAIL = '93.184.216.35';

let image: Promise<ChildProcess> | null = null;

/** What every container of this test file is made from. It goes with this process. */
async function makeImage(): Promise<ChildProcess> {
  if (process.getuid?.() !== 0) throw new Error("the runner in Rust runs as one of the image's users here, so these tests need root");
  const nothing = '/bin/true';
  const args = ['--mount', 'sh', `${MACHINE}/image.sh`, built('tilee-workspace'), nothing, path.join(ROOT, 'docker/workspace/users.sh'), path.join(ROOT, 'docker/postgres')];
  const made = spawn('unshare', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const said = linesOf(made);
  const ended = endOf(made).then((code) => Promise.reject(new Error(`the image could not be made (${code}): ${said.join('\n')}`)));
  await Promise.race([waitFor(() => said.includes('made'), 20_000), ended]);
  ended.catch(() => {});
  // bin/board still starts today's helper by its name. With the runner in TypeScript that goes, and bin/board starts the new one.
  const pipe = "import os, sys; os.execv('/opt/board/runner/exec/board-pipe', ['board-pipe', sys.argv[2]])";
  // What the agents' homes are set up from, and Codex by the full path by which its tools work as another user.
  const rest = `cd /mnt/image/opt; echo "$4" > board/runner/exec/board_exec.py; install -m 0755 "$1" board/bin/tilee-runner; cp -R "$2" board/workspace-template; cp -R "$5" fake-cli
    install -D -m 0755 "$3" ../usr/local/bin/node; install -m 0755 "$5/codex-image" ../usr/local/bin/codex
    ln -sf ../../lib/postgresql/17/bin/psql ../usr/local/bin/psql
    for agent in antigravity codex copilot; do cp -R "$6/$agent" board/; done
    install -d -m 0755 ../etc/claude-code; install -m 0644 "$6/claude-code/managed-mcp.json" ../etc/claude-code/; echo "$7" > ../etc/claude-code/managed-settings.json
    chown -R root:root .; chmod -R go=u-w board/workspace-template board/antigravity board/codex board/copilot fake-cli`;
  const given = [built('tilee-runner'), path.join(ROOT, 'workspace-template'), process.execPath, pipe, STAND_INS, path.join(ROOT, 'docker'), claudesRules()];
  await run('nsenter', [`--mount=/proc/${made.pid}/ns/mnt`, 'sh', '-euc', rest, 'sh', ...given]);
  return made;
}

/** What nobody but the image says of Claude Code. Its rule for pages still starts today's helper with Python; the new one is a program. */
function claudesRules(): string {
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'docker/claude-code/managed-settings.json'), 'utf8'));
  const [hook] = rules.hooks.PreToolUse[0].hooks;
  [hook.command, hook.args] = [hook.args.at(-1), []];
  return JSON.stringify(rules);
}

export async function runInContainer(): Promise<(setting: Setting) => Promise<Running>> {
  const { pid: imagePid } = await (image ??= makeImage());
  const place = await tempDir('tilee-workspace-');
  const volumes = path.join(place, 'volumes');
  fs.mkdirSync(path.join(volumes, 'database'), { recursive: true });

  return async ({ hub, token, more, outThere, mailServer, home }) => {
    const { port } = new URL(hub);
    const projects = outThere && {
      BOARD_PROJECTS_TEST_HOSTS: `${HOST}=127.0.0.1:${outThere.port}`,
      BOARD_PROJECTS_TEST_CA: '/opt/out-there.pem',
      BOARD_PROJECTS_TEST_PYPI: `https://${HOST}/simple/`,
    };
    const mail = mailServer && { BOARD_MAIL_TEST_HOSTS: `${SERVER}=${MAIL}:993`, BOARD_MAIL_TEST_CA: '/opt/mail-server.pem' };
    // As `compose.workspace.yaml` does it before every start: the volumes are prepared without the two folders in them
    // that are mounted on their own then. A box at home has a volume for its homes alone (`compose.connector.yaml`), but Docker
    // keeps the rest of its container too when it starts that again, as it is.
    const prepare = (how: string) => `printf %s ${token} | setpriv --no-new-privs --bounding-set=-all${PREPARE} --inh-caps=-all /opt/board/runner/exec/board-prep forward ${how}--token-stdin`;
    const volumesReady = `umount /files/kept; rmdir /files/kept 2> /dev/null || true
      ${prepare('')}
      for folder in /files/kept /workspace/memory; do mount --bind "$folder" "$folder"; done`;
    // Python's packages come from the stand-in there too.
    const pip = home && outThere && `[global]\nindex-url = https://${HOST}:${outThere.port}/simple/\ncert = /opt/out-there.pem`;
    const homeReady = `mkdir /aside; mount --move /workspace /aside; ${prepare('--connector ')}; mount --move /aside /workspace`;
    const before = `${home ? homeReady : volumesReady}
      ${pip ? `echo '127.0.0.1 ${HOST}' >> /etc/hosts; echo '${pip}' > /etc/pip.conf` : ''}
      install -d -o db -g db -m 0700 /var/lib/board/db
      echo '${outThere?.authority ?? ''}' > /opt/out-there.pem; echo '${mailServer?.authority ?? ''}' > /opt/mail-server.pem`;
    const env = Object.entries({ BOARD_HUB_URL: hub, PATH, ...IMAGES, ...projects, ...mail, ...more }).map(([name, value]) => `${name}=${value}`);
    const container = spawn('sh', [`${MACHINE}/run.sh`, String(imagePid), before, START, ...(home ? ['--connector'] : []), '/opt/board/bin/tilee-runner'], {
      env: { PATH: process.env.PATH, BOOT_ENV: env.join(' '), BOOT_PRIVS: '--no-new-privs', BOOT_VOLUMES: volumes, ...(home && { BOOT_MOUNTS: 'home workspace tmp' }) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const [log, ended] = [linesOf(container), endOf(container)];
    let over = false;
    void ended.then(() => (over = true));
    await waitFor(() => over || log.some((line) => line.includes(' start.runner ')), 20_000);
    if (over) throw new Error(`the container did not start:\n${log.join('\n')}`);
    // Below run.sh, the container's first process is the child of `unshare`.
    const childOf = async (pid: number | undefined) => Number(await run('pgrep', ['-f', '-P', String(pid), 'unshare|tini']));
    const init = await childOf(await childOf(container.pid));
    const doors: [address: string, at: number, there: number][] = [
      ...(mailServer ? [[MAIL, 993, mailServer.port] as [string, number, number]] : []),
      ...Object.entries(home ?? {}).map(([address, there]): [string, number, number] => [address, 80, there]),
      ...(outThere ? [outThere.port] : []).map((there): [string, number, number] => ['127.0.0.1', there, there]),
      // The runner goes on as soon as it finds the server, so that is the last.
      ['127.0.0.1', Number(port), Number(port)],
    ];
    for (const [address, at, there] of doors) {
      if (address !== '127.0.0.1') await run('nsenter', [`--target=${init}`, '--net', 'ip', 'address', 'add', `${address}/32`, 'dev', 'lo']);
      const door = await openDoor(init, there, [address, at], place);
      void ended.then(() => door.close());
    }

    const within = [`--target=${init}`, '--mount', '--net', '--pid', '--root', '--wdns=/workspace'];
    const like = (user: string, groups: string) => ['setpriv', `--reuid=${user}`, `--regid=${user}`, groups, '--no-new-privs', '--bounding-set=-all', '--inh-caps=-all'];
    const its = (user = 'work') => ['env', '-i', 'PATH=/usr/local/bin:/usr/bin:/bin', `HOME=/home/${user}`, 'LANG=C.UTF-8', 'PGHOST=/run/board/db', 'PGDATABASE=board'];
    return {
      log,
      ended,
      // As every command of `work` has it: others who may write in the repository can change what it makes.
      sh: (script) => run('nsenter', [...within, ...like('work', '--init-groups'), ...its(), 'sh', '-euc', `umask 002; ${script}`]),
      asRoot: (script) => run('nsenter', [...within, ...its(), 'sh', '-euc', script]),
      // Most of them may run no shell, so the one of this script is let in to it.
      as: (user, script) => unlessEnded(() => run('nsenter', [...within, ...like(user, '--groups=posix-sh'), ...its(user), 'sh', '-euc', `cd; ${script}`])),
      stop() {
        process.kill(init, 'SIGTERM');
        return ended;
      },
    };
  };
}

/** When the last program of an agent is over, whatever else its user runs is ended too, for as long as anything is there, a script of a test among it. That one runs again then. */
async function unlessEnded(script: () => Promise<string>): Promise<string> {
  for (let left = 20; ; left -= 1) {
    try {
      return await script();
    } catch (error) {
      if (left === 0 || !(error instanceof Failed && error.wasEnded)) throw error;
      await sleep(100);
    }
  }
}

/** Has the container reach a port of this machine at an address and port of its own: from there by a socket in a folder, which both networks see. */
async function openDoor(container: number, port: number, [address, own]: readonly [string, number], place: string): Promise<{ close(): void }> {
  const socket = path.join(place, `door-${container}-${port}`);
  const way = (from: net.Socket, to: net.Socket) => {
    from.pipe(to).pipe(from);
    for (const [one, other] of [[from, to], [to, from]] as const) one.on('error', () => other.destroy()).on('close', () => other.destroy());
  };
  const outside = net.createServer((asked) => way(asked, net.connect(port, '127.0.0.1')));
  await new Promise<void>((resolve) => outside.listen(socket, resolve));
  const script = `const net = require('node:net'); const way = ${way.toString()}; net.createServer((asked) => way(asked, net.connect(${JSON.stringify(socket)}))).listen(${own}, '${address}');`;
  const inside = spawn('nsenter', [`--target=${container}`, '--net', process.execPath, '-e', script], { stdio: ['ignore', 'ignore', 'inherit'] });
  return {
    close() {
      inside.kill();
      outside.close();
      fs.rmSync(socket, { force: true });
    },
  };
}
