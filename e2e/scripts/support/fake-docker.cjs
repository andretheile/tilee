// A stand-in for the docker command-line program, for the provisioner's tests and the tests of the
// scripts' flags for the provisioner. It knows exactly the calls scripts/lib.sh,
// scripts/add-workspace, scripts/remove-workspace and crates/provisioner/src/machine.rs make, keeps its
// containers, networks, volumes and images in state.json next to itself, and records every call in
// calls.jsonl: the arguments, the whole environment and, for `docker run --interactive`, what came
// on standard input. Anything it does not know fails loudly (exit 2), so that a new call shows up.
//
// The test copies it next to a `docker` file that starts it with the test's own node (the scripts
// run with a search path built from scratch, which has no node on it).
//
// Faults (state.faults): prepFails, runFails (the workspace's docker run), stopExit137,
// networkCreateFails, lsFails (docker container ls and inspect: a daemon that is away), imagePull
// (what a docker run without --pull never does when the image is missing), wait (a container name
// whose docker run waits until the file <dir>/go-<name> exists, after writing <dir>/waiting-<name>),
// raceSubnets (subnets that another create takes the moment before this one asks
// for them: a network other-<n> is made with it, and this create is refused as Docker refuses an
// overlapping pool), raceCount (the same for whatever block the next so many creates ask for),
// noConnect (container names whose log never says that the runner connected). state.memoryLimit
// false is a Docker that cannot limit a container's memory (`docker info`, MemoryLimit), and state.processors how many
// processors its computer has (4 when not set).
//
// Networks have a subnet (state.networks[n].subnet); one made without --subnet gets a
// /16 of 172.18.0.0 and on, as Docker's own pools give. A container on the host's network (--network
// host) is never started by the scripts: it fails loudly (exit 2).
// `docker exec <container> board-provisioner pause|resume|status`, for a running
// container, answers as the provisioner does, from state.provisionerPaused;
// state.faults.provisionerSilent makes it not answer. state.faults.runFailsWith is the words of a
// workspace's docker run that fails.
// `docker pull` fetches from state.registry[<name>:<tag>] = { digest, labels, signedBy }, `docker tag`
// names an image, and a run of cosign (scripts/official-build) finds the signature good when the
// identity it asks for is the image's signedBy.
// `docker exec <hub> tilee-hub admin busy|agents <handle>` runs the real admin CLI
// of a hub of the tests when state.hubAdmin = { program, args, env } says where, and the other admin
// commands too; without it, `busy` answers from state.busy[handle] (lines of reasons), `agents`
// from state.agents[handle] (its lines), and `workspaces` that none has slept.

'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.dirname(process.argv[1]);
const STATE = path.join(DIR, 'state.json');
const CALLS = path.join(DIR, 'calls.jsonl');
const LOCK = path.join(DIR, 'lock');
const args = process.argv.slice(2);

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// The lock is a link that names the process which has it, so that a call that was killed keeps it from nobody.
let locked = false;
function lock() {
  for (let i = 0; i < 2000; i++) {
    if (takes(LOCK)) {
      locked = true;
      return;
    }
    // One call at a time looks after a lock that was left, so that none removes the next one's.
    const look = `${LOCK}.look`;
    if (takes(look)) {
      if (isLeft(LOCK)) fs.rmSync(LOCK, { force: true });
      fs.rmSync(look, { force: true });
    }
    sleep(5);
  }
  throw new Error('fake docker: no lock');
}
function takes(link) {
  try {
    fs.symlinkSync(String(process.pid), link);
    return true;
  } catch {
    return false;
  }
}
function isLeft(link) {
  try {
    process.kill(Number(fs.readlinkSync(link)), 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}
function unlock() {
  if (locked) fs.rmSync(LOCK, { force: true });
  locked = false;
}

function load() {
  const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  s.containers ??= {};
  s.networks ??= {};
  s.volumes ??= {};
  s.images ??= {};
  s.faults ??= {};
  s.counter ??= 0;
  return s;
}
function save(s) {
  // Whole or not at all: a test reads it while a call writes it.
  const tmp = `${STATE}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
  fs.renameSync(tmp, STATE);
}

let stdinText = null;
function readStdin() {
  if (stdinText !== null) return stdinText;
  try {
    stdinText = fs.readFileSync(0, 'utf8');
  } catch {
    stdinText = '';
  }
  return stdinText;
}

function out(text) {
  process.stdout.write(text);
}
function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  finish(code);
}
let finished = false;
function finish(code) {
  if (!finished) {
    finished = true;
    unlock();
  }
  process.exit(code);
}

const UNITS = { '': 1, b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 };
function bytes(text) {
  const m = /^(\d+)([bkmg]?)$/i.exec(text || '');
  return m ? Number(m[1]) * UNITS[m[2].toLowerCase()] : 0;
}

/** A network a test put into the state without an id: one of its name, the same every time. */
function networkId(name) {
  return require('node:crypto').createHash('sha256').update(name).digest('hex');
}

function id(s) {
  s.counter++;
  return (s.counter.toString(16).padStart(4, '0') + 'f'.repeat(60)).slice(0, 64);
}

/** [first, last] of an IPv4 subnet a.b.c.d/n, as numbers; null for anything else. */
function span(cidr) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr || '');
  if (!m) return null;
  const start = ((Number(m[1]) << 24) >>> 0) + (Number(m[2]) << 16) + (Number(m[3]) << 8) + Number(m[4]);
  const size = 2 ** (32 - Number(m[5]));
  return [start - (start % size), start - (start % size) + size - 1];
}
const overlaps = (a, b) => a !== null && b !== null && a[0] <= b[1] && b[0] <= a[1];


// ------------------------------------------------------------------------ templates

function template(t, kind, o) {
  let m;
  if (kind === 'container') {
    if (t === '{{.State.Running}}') return String(o.running);
    if (t === '{{.State.ExitCode}}') return String(o.exitCode ?? 0);
    if (t === '{{if .Config.StopTimeout}}{{.Config.StopTimeout}}{{else}}10{{end}}') return String(o.stopTimeout ?? 10);
    if (t === '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}') return o.networks.map((n) => `${n}\n`).join('');
    if ((m = /^\{\{index \.Config\.Labels "([^"]+)"\}\}$/.exec(t))) return o.labels[m[1]] ?? '';
    if (t === '{{.Image}}') return o.image;
    if (t === '{{.Id}}') return o.id;
    if (t === '{{.Name}}') return `/${o.name}`;
    // What scripts/update-workspaces reads of a workspace's container.
    if (t === '{{.State.StartedAt}}') return o.startedAt ?? '0001-01-01T00:00:00Z';
    if (t === '{{.HostConfig.Memory}} {{.HostConfig.NanoCpus}} {{.HostConfig.PidsLimit}}') return `${o.memory} ${o.nanoCpus} ${o.pids ?? '<nil>'}`;
    if (t === '{{range .Config.Env}}{{println .}}{{end}}') return o.env.map((e) => `${e}\n`).join('');
  }
  if (kind === 'network' && t === '{{range .IPAM.Config}}{{println .Subnet}}{{end}}') return o.subnet ? `${o.subnet}\n` : '';
  if (kind === 'network' && t === '{{range .Containers}}{{println .Name}}{{end}}') return o.containers.map((c) => `${c}\n`).join('');
  if ((kind === 'volume' || kind === 'network') && (m = /^\{\{index \.Labels "([^"]+)"\}\}$/.exec(t))) return o.labels[m[1]] ?? '';
  if (kind === 'image') {
    if (t === '{{.Id}}') return o.id;
    if (t === '{{range .RepoDigests}}{{println .}}{{end}}') return (o.repoDigests ?? []).map((d) => `${d}\n`).join('');
    if ((m = /^\{\{with \.Config\.Labels\}\}\{\{index \. "([^"]+)"\}\}\{\{end\}\}$/.exec(t))) return (o.labels ?? {})[m[1]] ?? '';
  }
  fail(`fake docker: unsupported template for ${kind}: ${t}`, 2);
}

function containerJson(c) {
  const networks = {};
  for (const n of c.networks) networks[n] = {};
  return {
    Id: c.id,
    Name: `/${c.name}`,
    Image: c.image,
    Config: { Labels: c.labels, StopTimeout: c.stopTimeout ?? null, Env: c.env, Hostname: c.hostname },
    State: { Running: c.running, ExitCode: c.exitCode ?? 0, StartedAt: c.startedAt ?? '0001-01-01T00:00:00Z' },
    HostConfig: { Memory: c.memory, NanoCpus: c.nanoCpus, PidsLimit: c.pids, CapAdd: c.capAdd, CapDrop: c.capDrop, SecurityOpt: c.securityOpt, NetworkMode: c.network, RestartPolicy: { Name: c.restart } },
    NetworkSettings: { Networks: networks },
    Mounts: c.mounts.map((m) => ({ Type: 'volume', Name: m.split(':')[0], Destination: m.split(':')[1] })),
  };
}

/** Splits `inspect` arguments into the format and the names. */
function inspectArgs(rest) {
  let format = null;
  const names = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '-f' || a === '--format') format = rest[++i];
    else if (a.startsWith('--format=')) format = a.slice(9);
    else if (a.startsWith('-')) fail(`fake docker: unknown inspect option ${a}`, 2);
    else names.push(a);
  }
  return { format, names };
}

function inspect(kind, table, rest, json, notFound) {
  const { format, names } = inspectArgs(rest);
  if (names.length === 0) fail('fake docker: inspect needs a name', 2);
  let code = 0;
  const found = [];
  for (const name of names) {
    const o = table(name);
    if (!o) {
      process.stderr.write(`Error: No such ${notFound}: ${name}\n`);
      code = 1;
      continue;
    }
    found.push(o);
  }
  if (format !== null) for (const o of found) out(`${template(format, kind, o)}\n`);
  else out(`${JSON.stringify(found.map(json), null, 4)}\n`);
  finish(code);
}

// ------------------------------------------------------------------------ published images

/** What the registry holds under <name>:<tag> or <name>@<digest>. */
function published(s, ref) {
  const [name, digest] = ref.split('@');
  return digest ? Object.entries(s.registry ?? {}).find(([n, x]) => n.slice(0, n.lastIndexOf(':')) === name && x.digest === digest)?.[1] : (s.registry ?? {})[ref];
}

function pull(s, rest) {
  const quiet = rest.includes('--quiet');
  const ref = rest.find((a) => !a.startsWith('--'));
  const found = published(s, ref);
  if (!found) fail(`Error response from daemon: failed to resolve reference "${ref}": ${ref}: not found`);
  const name = ref.includes('@') ? ref.split('@')[0] : ref.slice(0, ref.lastIndexOf(':'));
  // The image's id is not the digest it was fetched under, as in Docker's classic store.
  const image = `sha256:${networkId(found.digest)}`;
  s.images[ref] = image;
  (s.imageInfo ??= {})[image] = { repoDigests: [`${name}@${found.digest}`], labels: found.labels ?? {} };
  save(s);
  out(quiet ? `${ref}\n` : `Pulling from ${name}\nDigest: ${found.digest}\nStatus: Downloaded newer image for ${ref}\n${ref}\n`);
  finish(0);
}

function cosign(s, command) {
  const value = (flag) => command[command.indexOf(flag) + 1];
  const found = published(s, command[command.length - 1]);
  if (command[0] !== 'verify-attestation' || value('--type') !== 'slsaprovenance1' || value('--certificate-oidc-issuer') !== 'https://token.actions.githubusercontent.com') fail(`fake docker: cosign ${command.join(' ')}`, 2);
  if (!found?.signedBy) fail('Error: no matching attestations: \u001b[31mnone', 1);
  if (found.signedBy !== value('--certificate-identity')) fail(`Error: no matching attestations: expected ${value('--certificate-identity')}, got ${found.signedBy}`, 1);
  out('{"payloadType":"application/vnd.in-toto+json"}\n');
  finish(0);
}

// ------------------------------------------------------------------------ docker run

const RUN_VALUE = new Set(['--name', '--hostname', '--label', '--network', '--restart', '--stop-timeout', '--memory', '--memory-swap', '--cpus', '--pids-limit', '--security-opt', '--cap-drop', '--cap-add', '--env', '-e', '--volume', '-v', '--user', '--entrypoint', '--mount', '--pull', '--workdir', '-w', '--tmpfs', '--group-add', '--log-driver', '--log-opt']);
const RUN_FLAG = new Set(['--detach', '-d', '--rm', '--interactive', '-i', '--read-only', '--init']);

function parseRun(rest) {
  const o = { flags: new Set(), values: {}, image: null, command: [] };
  let i = 0;
  for (; i < rest.length; i++) {
    const a = rest[i];
    if (RUN_FLAG.has(a)) o.flags.add(a);
    else if (RUN_VALUE.has(a)) (o.values[a] ??= []).push(rest[++i]);
    else if (a.startsWith('-')) fail(`fake docker: unknown run option ${a}`, 2);
    else break;
  }
  o.image = rest[i];
  o.command = rest.slice(i + 1);
  return o;
}

function run(s, rest) {
  const r = parseRun(rest);
  const one = (k) => (r.values[k] ? r.values[k][r.values[k].length - 1] : undefined);
  const name = one('--name');
  const interactive = r.flags.has('-i') || r.flags.has('--interactive');
  if (!r.image) fail('fake docker: run without an image', 2);
  if (r.image.startsWith('ghcr.io/sigstore/cosign/cosign@sha256:')) return cosign(s, r.command);
  if (!s.images[r.image]) {
    if (one('--pull') === 'never') fail(`docker: Error response from daemon: No such image: ${r.image}`, 125);
    // What Docker would do: pull it. Recorded, so that a test sees it happened.
    s.pulled = [...(s.pulled ?? []), r.image];
    if (!s.faults.imagePull) {
      save(s);
      fail(`Unable to find image '${r.image}' locally\ndocker: Error response from daemon: pull access denied for ${r.image}`, 125);
    }
    s.images[r.image] = `sha256:${id(s)}`;
  }
  if (name && s.containers[name]) fail(`docker: Error response from daemon: Conflict. The container name "/${name}" is already in use.`, 125);
  // scripts/start-provisioner's short-lived containers of the provisioner's image.
  if (r.flags.has('--rm') && one('--entrypoint') === 'stat') {
    out(`${s.faults.socketGroup ?? 999}\n`);
    finish(0);
  }
  // Nothing is ever started on the host's network.
  if (one('--network') === 'host') fail('fake docker: a container on the host\'s network', 2);
  if (r.flags.has('--rm') && r.command[0] === 'board-provisioner' && r.command[1] === 'token-check') finish(s.storedToken ? 0 : 1);
  if (r.flags.has('--rm') && interactive && r.command[0] === 'board-provisioner' && r.command[1] === 'store-token') {
    s.storedToken = readStdin().trim();
    save(s);
    finish(0);
  }
  if (interactive && r.flags.has('--rm') && r.image === 'board-link:latest') {
    // scripts/join-hub: this machine's end of the link, before it runs. Its volume holds what `accept`
    // took (state.link), and a code is JSON here; the program itself has tests of its own (crates/link).
    const [command] = r.command;
    if (command === 'accept') {
      const code = readStdin().trim();
      if (!code.startsWith('{')) fail('tilee-link: this is no code of scripts/machines add');
      s.link = JSON.parse(code);
      save(s);
      out(`${s.link.machine}\n`);
      finish(0);
    }
    if (command === 'code-token') {
      out(`${JSON.parse(readStdin()).token}\n`);
      finish(0);
    }
    if (command === 'name') {
      if (!s.link) fail('tilee-link: this machine belongs to no hub yet: scripts/join-hub');
      out(`${s.link.machine}\n`);
      finish(0);
    }
    if (command === 'check') {
      if (s.faults.linkCheck) fail(`tilee-link: ${s.faults.linkCheck}`);
      finish(0);
    }
    fail(`fake docker: link command ${r.command.join(' ')}`, 2);
  }
  if (interactive && r.flags.has('--rm')) {
    // A short-lived container: board-prep (scripts/lib.sh prepare_volumes).
    readStdin();
    if (s.faults.prepFails) fail('board-prep: stand-in failure while preparing the volumes', 1);
    out('board-prep: the volumes are ready for this image\n');
    finish(0);
  }
  if (!(r.flags.has('--detach') || r.flags.has('-d'))) fail('fake docker: a run that is neither --rm -i nor --detach', 2);
  if (s.faults.runFails) fail('docker: Error response from daemon: stand-in failure starting the container.', 125);
  if (s.faults.runFailsWith) fail(s.faults.runFailsWith, 125);
  const labels = {};
  for (const l of r.values['--label'] ?? []) {
    const eq = l.indexOf('=');
    labels[eq < 0 ? l : l.slice(0, eq)] = eq < 0 ? '' : l.slice(eq + 1);
  }
  const network = one('--network') ?? 'bridge';
  const c = {
    id: id(s),
    name,
    image: s.images[r.image],
    imageRef: r.image,
    labels,
    running: true,
    exitCode: 0,
    stopTimeout: one('--stop-timeout') ? Number(one('--stop-timeout')) : null,
    // Docker drops the limit, with a warning only, where it cannot set one.
    memory: s.memoryLimit === false ? 0 : bytes(one('--memory')),
    nanoCpus: one('--cpus') ? Math.round(Number(one('--cpus')) * 1e9) : 0,
    pids: one('--pids-limit') ? Number(one('--pids-limit')) : null,
    capAdd: r.values['--cap-add'] ?? null,
    capDrop: r.values['--cap-drop'] ?? null,
    securityOpt: r.values['--security-opt'] ?? null,
    env: [...(r.values['--env'] ?? []), ...(r.values['-e'] ?? [])],
    hostname: one('--hostname'),
    restart: one('--restart'),
    network,
    networks: network === 'none' ? [] : [network],
    mounts: r.values['--volume'] ?? [],
    args: rest,
    startedAt: new Date().toISOString().replace(/\.(\d{3})Z$/, (_, ms) => `.${ms}${String(process.hrtime()[1]).padStart(9, '0').slice(3, 9)}Z`),
  };
  s.containers[name] = c;
  if (s.networks[network]) s.networks[network].containers.push(name);
  save(s);
  out(`${c.id}\n`);
  finish(0);
}

// ------------------------------------------------------------------------ main

function record() {
  const entry = { args, env: { ...process.env } };
  const interactive = (args[0] === 'run' || args[2] === 'board-link') && (args.includes('-i') || args.includes('--interactive'));
  if (interactive) entry.stdin = readStdin();
  fs.appendFileSync(CALLS, `${JSON.stringify(entry)}\n`);
}

/** Where `admin` stands in a call of the hub's admin CLI; -1 in any other. */
const adminAt = () => args.findIndex((arg, i) => arg === 'admin' && args[i - 1] === 'tilee-hub');

/**
 * `docker exec <hub> tilee-hub admin hold <handle> --check` (scripts/lib.sh,
 * hold_check), which add-workspace, remove-workspace and restore-database ask before they
 * change anything. A read of the hub, not recorded among the calls, so that what the scripts change is
 * compared without it; answered from state.held[handle] (the reason, exit code 3), else not held.
 */
function holdCheck() {
  const at = adminAt();
  if (args[0] !== 'exec' || at < 0 || args[at + 1] !== 'hold' || !args.includes('--check')) return false;
  let held = null;
  try {
    held = (JSON.parse(fs.readFileSync(STATE, 'utf8')).held ?? {})[args[at + 2]] ?? null;
  } catch {
    held = null;
  }
  if (held) {
    process.stderr.write(`the workspace of "${args[at + 2]}" is not to be touched now: ${held}\n`);
    process.exit(3);
  }
  process.exit(0);
}

/**
 * On a machine whose hub is on another one (scripts/join-hub) the container of the hub's name is the
 * link, which has no such program, and the scripts ask the hub through the provisioner: that question is the
 * hub's admin CLI's here too, once it is recorded as it was asked.
 */
function throughTheProvisioner() {
  const hub = args[0] === 'exec' ? load().containers[args[2] === 'board-provisioner' ? 'board-hub' : args[1]] : undefined;
  const elsewhere = hub?.labels['board.role'] === 'link-machine';
  if (args[3] === 'hub-admin') {
    if (!elsewhere) fail('fake docker: hub-admin on the hub\'s own machine', 2);
    args.splice(1, 3, 'board-hub', 'tilee-hub', 'admin');
  } else if (elsewhere && args[2] === 'tilee-hub') fail('OCI runtime exec failed: exec: "tilee-hub": executable file not found in $PATH', 127);
}

function main() {
  if (args[3] !== 'hub-admin') holdCheck();
  record();
  throughTheProvisioner();
  holdCheck();
  // A docker run that a test holds: it waits outside the lock, so that everything else goes on.
  if (args[0] === 'run' && !args.includes('--rm')) {
    const name = args[args.indexOf('--name') + 1];
    const peek = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    if (peek.faults && peek.faults.wait && peek.faults.wait.includes(name)) {
      fs.writeFileSync(path.join(DIR, `waiting-${name}`), '');
      for (let i = 0; i < 600 && !fs.existsSync(path.join(DIR, `go-${name}`)); i++) sleep(50);
    }
  }
  lock();
  const s = load();
  const [a0, a1, ...rest] = args;
  if (a0 === 'info') {
    // Whether it can limit a container's memory: state.memoryLimit false is a kernel whose memory
    // controller is off.
    if (args.includes('{{.MemoryLimit}}')) {
      out(s.memoryLimit === false ? 'false\n' : 'true\n');
      finish(0);
    }
    if (args.includes('{{.NCPU}}')) {
      out(`${s.processors ?? 4}\n`);
      finish(0);
    }
    fail(`fake docker: info ${args.slice(1).join(' ')} is not supported`);
  }
  const containerTable = (n) => s.containers[n] ?? Object.values(s.containers).find((c) => c.id === n);
  const away = () => fail('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?');
  if (a0 === 'container' && a1 === 'inspect' && s.faults.lsFails) {
    // As Docker: the list of what it found, empty, all the same.
    out('[]\n');
    away();
  }
  if (a0 === 'container' && a1 === 'inspect') return inspect('container', containerTable, rest, containerJson, 'container');
  if (a0 === 'container' && a1 === 'ls') {
    // scripts/update-workspaces asks for the names.
    const names = rest.join(' ') === '--all --format {{.Names}}';
    const known = ['--all', '--quiet', '--no-trunc'];
    if (!names && rest.some((x) => !known.includes(x))) fail(`fake docker: unknown container ls options ${rest.join(' ')}`, 2);
    if (s.faults.lsFails) away();
    // As Docker: without --all only the containers that run.
    out(Object.values(s.containers).filter((c) => c.running || rest.includes('--all')).map((c) => `${names ? c.name : c.id}\n`).join(''));
    finish(0);
  }
  if (a0 === 'pull') return pull(s, args.slice(1));
  if (a0 === 'tag') {
    if (!s.images[a1]) fail(`Error response from daemon: No such image: ${a1}`);
    s.images[rest[0]] = s.images[a1];
    save(s);
    finish(0);
  }
  const imageTable = (n) => {
    const image = s.images[n] ?? Object.values(s.images).find((x) => x === n);
    return image ? { id: image, ...(s.imageInfo ?? {})[image] } : null;
  };
  if (a0 === 'image' && a1 === 'inspect') return inspect('image', imageTable, rest, (o) => ({ Id: o.id }), 'image');
  const networkTable = (n) => s.networks[n] ?? Object.values(s.networks).find((x) => (x.id ?? networkId(x.name)) === n);
  if (a0 === 'network' && a1 === 'inspect') return inspect('network', networkTable, rest, (n) => ({ Id: n.id ?? networkId(n.name), Name: n.name, Labels: n.labels, Containers: n.containers, IPAM: { Config: n.subnet ? [{ Subnet: n.subnet }] : [] } }), 'network');
  if (a0 === 'volume' && a1 === 'inspect') return inspect('volume', (n) => s.volumes[n], rest, (v) => ({ Name: v.name, Labels: v.labels, CreatedAt: v.createdAt }), 'volume');
  if (a0 === 'network' && a1 === 'ls') {
    let filter = null;
    let quiet = false;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--filter') filter = rest[++i];
      else if (rest[i] === '--quiet' || rest[i] === '-q') quiet = true;
      else if (rest[i] === '--format') {
        if (rest[++i] !== '{{.Name}}') fail('fake docker: network ls format', 2);
      } else if (rest[i] !== '--no-trunc') fail(`fake docker: network ls option ${rest[i]}`, 2);
    }
    let list = Object.values(s.networks);
    if (filter) {
      const key = filter.replace(/^label=/, '');
      list = list.filter((n) => key in n.labels);
    }
    out(list.map((n) => `${quiet ? n.id ?? networkId(n.name) : n.name}\n`).join(''));
    finish(0);
  }
  if (a0 === 'volume' && a1 === 'ls') {
    if (rest.join(' ') !== '--quiet') fail(`fake docker: volume ls options ${rest.join(' ')}`, 2);
    out(Object.keys(s.volumes).map((n) => `${n}\n`).join(''));
    finish(0);
  }
  const labelsOf = (list) => {
    const labels = {};
    for (const l of list) {
      const eq = l.indexOf('=');
      labels[l.slice(0, eq)] = l.slice(eq + 1);
    }
    return labels;
  };
  if (a0 === 'network' && a1 === 'create') {
    const labels = [];
    let name = null;
    let subnet = null;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--label') labels.push(rest[++i]);
      else if (rest[i] === '--driver') i++;
      else if (rest[i] === '--subnet') subnet = rest[++i];
      else if (rest[i].startsWith('-')) fail(`fake docker: network create option ${rest[i]}`, 2);
      else name = rest[i];
    }
    if (s.networks[name]) fail(`Error response from daemon: network with name ${name} already exists`);
    if (s.faults.networkCreateFails) fail('Error response from daemon: could not find an available, non-overlapping IPv4 address pool');
    if (subnet !== null) {
      const wanted = span(subnet);
      if (!wanted || wanted[0] !== span(subnet.replace(/\/\d+$/, '/32'))[0]) fail(`Error response from daemon: invalid network config:\ninvalid subnet ${subnet}`);
      // Another create took this block the moment before: one of these blocks, or whichever
      // block the next raceCount creates ask for.
      const race = s.faults.raceSubnets ?? [];
      if (race.includes(subnet) || (s.faults.raceCount ?? 0) > 0) {
        if (race.includes(subnet)) s.faults.raceSubnets = race.filter((x) => x !== subnet);
        else s.faults.raceCount -= 1;
        const other = `other-${s.counter}`;
        s.networks[other] = { id: id(s), name: other, labels: {}, containers: [], subnet };
        save(s);
      }
      if (Object.values(s.networks).some((n) => overlaps(span(n.subnet), wanted))) fail('Error response from daemon: invalid pool request: Pool overlaps with other one on this address space');
    } else {
      // Docker's own pools: the next /16 of 172.18.0.0 and on that no network has.
      for (let k = 18; ; k++) {
        const candidate = `172.${k}.0.0/16`;
        if (!Object.values(s.networks).some((n) => overlaps(span(n.subnet), span(candidate)))) {
          subnet = candidate;
          break;
        }
      }
    }
    const made = id(s);
    s.networks[name] = { id: made, name, labels: labelsOf(labels), containers: [], subnet };
    save(s);
    out(`${made}\n`);
    finish(0);
  }
  if (a0 === 'network' && a1 === 'connect') {
    const plain = rest.filter((x, i) => x !== '--alias' && rest[i - 1] !== '--alias');
    const [net, container] = plain;
    if (!s.networks[net] || !s.containers[container]) fail('Error response from daemon: no such network or container');
    s.networks[net].containers.push(container);
    s.containers[container].networks.push(net);
    save(s);
    finish(0);
  }
  if (a0 === 'network' && a1 === 'disconnect') {
    const [net, container] = rest;
    if (!s.networks[net] || !s.containers[container]) fail('Error response from daemon: no such network or container');
    s.networks[net].containers = s.networks[net].containers.filter((c) => c !== container);
    s.containers[container].networks = s.containers[container].networks.filter((n) => n !== net);
    save(s);
    finish(0);
  }
  if (a0 === 'network' && a1 === 'rm') {
    const [name] = rest;
    if (!s.networks[name]) fail(`Error response from daemon: network ${name} not found`);
    if (s.networks[name].containers.length > 0) fail(`Error response from daemon: error while removing network: network ${name} has active endpoints`);
    delete s.networks[name];
    save(s);
    out(`${name}\n`);
    finish(0);
  }
  if (a0 === 'volume' && a1 === 'create') {
    const labels = [];
    let name = null;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--label') labels.push(rest[++i]);
      else if (rest[i].startsWith('-')) fail(`fake docker: volume create option ${rest[i]}`, 2);
      else name = rest[i];
    }
    s.volumes[name] ??= { name, labels: labelsOf(labels), createdAt: new Date(Date.now() + s.counter).toISOString() };
    id(s);
    save(s);
    out(`${name}\n`);
    finish(0);
  }
  if (a0 === 'volume' && a1 === 'rm') {
    if (rest.length !== 1 || rest[0].startsWith('-')) fail(`fake docker: volume rm ${rest.join(' ')}`, 2);
    const [name] = rest;
    if (!s.volumes[name]) fail(`Error response from daemon: get ${name}: no such volume`);
    const user = Object.values(s.containers).find((c) => c.mounts.some((m) => m.split(':')[0] === name));
    if (user) fail(`Error response from daemon: remove ${name}: volume is in use - [${user.id}]`);
    delete s.volumes[name];
    s.deletedVolumes = [...(s.deletedVolumes ?? []), name];
    save(s);
    out(`${name}\n`);
    finish(0);
  }
  const top = args.slice(1);
  if (a0 === 'rm') {
    const names = top.filter((x) => x !== '--force' && x !== '-f');
    let code = 0;
    for (const n of names) {
      const c = containerTable(n);
      if (!c) {
        process.stderr.write(`Error response from daemon: No such container: ${n}\n`);
        code = 1;
        continue;
      }
      if (c.running && !top.includes('--force') && !top.includes('-f')) fail('cannot remove a running container');
      for (const net of Object.values(s.networks)) net.containers = net.containers.filter((x) => x !== c.name);
      delete s.containers[c.name];
    }
    save(s);
    finish(code);
  }
  if (a0 === 'stop') {
    const c = containerTable(top[top.length - 1]);
    if (!c) fail(`Error response from daemon: No such container: ${top[top.length - 1]}`);
    if (s.faults.stopFails) fail('Error response from daemon: cannot stop container');
    c.running = false;
    c.exitCode = s.faults.stopExit137 ? 137 : 0;
    // The time it was given, as --time says.
    const time = top.indexOf('--time');
    c.stoppedWith = time >= 0 ? Number(top[time + 1]) : null;
    save(s);
    out(`${c.name}\n`);
    finish(0);
  }
  if (a0 === 'start') {
    // A container started again as it is.
    const c = containerTable(top[top.length - 1]);
    if (!c) fail(`Error response from daemon: No such container: ${top[top.length - 1]}`);
    if (s.faults.startFails) fail('Error response from daemon: cannot start container');
    c.running = true;
    c.exitCode = 0;
    c.startedAt = new Date().toISOString();
    save(s);
    out(`${c.name}\n`);
    finish(0);
  }
  if (a0 === 'run') return run(s, args.slice(1));
  if (a0 === 'exec' && args[2] === 'board-provisioner') {
    // The provisioner's commands, as scripts/update-workspaces asks them.
    const c = s.containers[args[1]];
    if (!c || !c.running) fail(`Error response from daemon: container ${args[1]} is not running`);
    if (s.faults.provisionerSilent) fail('The provisioner did not answer within 15 seconds; is it running? (its stored state: board-provisioner status)', 1);
    const command = args[3];
    if (command === 'pause') {
      const was = s.provisionerPaused === true;
      s.provisionerPaused = true;
      save(s);
      out(was ? 'Paused already.\n' : 'Paused: no job is given a place from now on, and every job that waits is held.\n');
      finish(0);
    }
    if (command === 'resume') {
      const was = s.provisionerPaused === true;
      s.provisionerPaused = false;
      save(s);
      out(was ? 'Resumed; 0 job(s) held by the pause go on, within the day\'s limits.\n' : 'Not paused.\n');
      finish(0);
    }
    if (command === 'status') {
      out(`Machine main: connected to the hub since 2026-11-28T12:00:00.000Z${s.provisionerPaused ? '; PAUSED (board-provisioner resume)' : ''}.\n`);
      finish(0);
    }
    fail(`fake docker: provisioner command ${command}`, 2);
  }
  if (a0 === 'exec' && args[3] === '/usr/local/bin/tilee-link') {
    // scripts/machines: the hub's end of the link, with the machines it lets in in state.machines.
    const c = s.containers[args[2]];
    if (!c || !c.running) fail(`Error response from daemon: container ${args[2]} is not running`);
    s.machines ??= {};
    const [command, machine, address] = args.slice(4);
    if (command === 'invite') {
      s.machines[machine] = address;
      save(s);
      out(`${JSON.stringify({ machine, address, token: readStdin().trim() })}\n`);
      finish(0);
    }
    if (command === 'machines') {
      out(Object.keys(s.machines).sort().map((m) => `${m} since 2026-12-01T00:00:00Z\n`).join(''));
      finish(0);
    }
    if (command === 'forget') {
      if (!(machine in s.machines)) fail(`tilee-link: no machine ${machine} is let in (see: machines)`);
      delete s.machines[machine];
      save(s);
      finish(0);
    }
    fail(`fake docker: link command ${args.slice(4).join(' ')}`, 2);
  }
  if (a0 === 'exec') {
    // Only the hub's admin CLI, as the scripts without the provisioner's flags call it.
    const at = adminAt();
    if (at < 0) fail(`fake docker: exec ${args.slice(1).join(' ')}`, 2);
    const [command, ...commandArgs] = args.slice(at + 1);
    // A command the test makes fail with a message of its choosing (faults.adminFails[command]).
    const refusal = (s.faults.adminFails ?? {})[command];
    if (typeof refusal === 'string') {
      process.stderr.write(refusal);
      finish(1);
    }
    // A hub of the tests answers with its real admin CLI, on its own data.
    if (s.hubAdmin && !['provisioner-token'].includes(command)) {
      unlock();
      const r = require('node:child_process').spawnSync(s.hubAdmin.program, [...s.hubAdmin.args, command, ...commandArgs], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, ...s.hubAdmin.env },
        timeout: 30_000,
      });
      process.stdout.write(r.stdout ?? '');
      process.stderr.write(r.stderr ?? '');
      finish(r.status ?? 1);
    }
    if (command === 'busy') {
      const reasons = (s.busy ?? {})[commandArgs[0]] ?? [];
      out(reasons.map((l) => `${l}\n`).join(''));
      finish(reasons.length > 0 ? 3 : 0);
    }
    if (command === 'agents') {
      const lines = (s.agents ?? {})[commandArgs[0]] ?? ['reported never'];
      out(lines.map((l) => `${l}\n`).join(''));
      finish(0);
    }
    if (command === 'workspaces') {
      out('No workspace has slept yet (or the server has no sleeping: PROVISIONER_SOCKET, SLEEP_AFTER, the provisioner\'s PROVISION_SLEEP).\n');
      finish(0);
    }
    if (command === 'workspace-token') {
      out(`${s.faults.hubToken ?? 'bw_' + 'h'.repeat(43)}\n`);
      process.stderr.write('New workspace token. It is shown only this once.\n');
      finish(0);
    }
    if (command === 'separate-users' || command === 'revoke-token') finish(0);
    if (command === 'provisioner-token') {
      s.tokensMade = (s.tokensMade ?? 0) + 1;
      save(s);
      out(`${s.faults.provisionerToken ?? 'bp_' + 'p'.repeat(43)}\n`);
      process.stderr.write('New provisioner token. It is shown only this once.\n');
      finish(0);
    }
    fail(`fake docker: admin command ${command}`, 2);
  }
  if (a0 === 'logs') {
    const c = containerTable(top[top.length - 1]);
    if (!c) fail('Error: No such container');
    const connects = c.running && !(s.faults.noConnect ?? []).includes(c.name);
    out(connects ? '2026-11-27T12:00:00.000Z info  triggers.connected\n2026-11-27T12:00:00.000Z info  hub.connected\n' : '');
    finish(0);
  }
  if (a0 === 'compose' || a0 === 'build') finish(0);
  fail(`fake docker: unknown command ${args.join(' ')}`, 2);
}

try {
  main();
} catch (error) {
  process.stderr.write(`fake docker crashed: ${error && error.stack}\n`);
  finish(70);
}
