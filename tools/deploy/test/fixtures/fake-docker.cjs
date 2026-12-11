// A stand-in for the docker command, for tools/deploy/test: it keeps images, tags, containers and
// volumes in docker-state.json beside it and notes every call in docker-calls.jsonl. It knows only
// what the deployer and the test repository's stand-in scripts ask:
//   image inspect, container inspect, volume inspect, tag, image rm, build, exec … admin.js busy,
//   run --rm … (the deployer's reads of the database, the schema and the provisioner's state),
//   compose up (what scripts/up does: the hub and the provisioner start from their :latest images,
//   the hub migrates the database to its schema, and does not get healthy on one it cannot read).
// What an image of a commit does comes from that commit's tree: image.json (schema, lowest,
// stateVersion, healthy, revision) and build-fails (the kinds that fail, or all when empty). A build
// notes the modes of the context's files. docker-state.json's failRead names a read that fails
// ("db", "schema", "prov"); failReadAfterUp sets it at the next compose up.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const dir = __dirname;
const stateFile = path.join(dir, 'docker-state.json');
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'docker-calls.jsonl'), JSON.stringify({ args, buildkit: process.env.DOCKER_BUILDKIT ?? null, cwd: process.cwd() }) + '\n');

const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 1));
const out = (text) => process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
const fail = (text, code = 1) => {
  process.stderr.write(`${text}\n`);
  process.exit(code);
};
const withTag = (ref) => (/:[^/]+$/.test(ref) ? ref : `${ref}:latest`);
const resolve = (ref) => (state.images[ref] ? ref : (state.tags[withTag(ref)] ?? null));
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const last = () => args[args.length - 1];
const container = (name) => state.containers[name] ?? null;

const [cmd, sub] = args;
if (cmd === 'image' && sub === 'inspect') {
  const id = resolve(last());
  if (!id) fail(`Error: No such image: ${last()}`);
  out(id);
} else if (cmd === 'image' && sub === 'rm') {
  const ref = withTag(last());
  if (!state.tags[ref]) fail(`Error: No such image: ${ref}`);
  delete state.tags[ref];
  save();
} else if (cmd === 'container' && sub === 'inspect') {
  const c = container(last());
  if (!c) fail(`Error: No such container: ${last()}`);
  const f = option('-f') ?? '';
  if (f.includes('com.docker.compose.project')) out(c.project ?? 'board');
  else if (f.includes('Health')) out(c.health);
  else if (f.includes('.Image')) out(c.image);
  else out('[]');
} else if (cmd === 'volume' && sub === 'inspect') {
  if (!state.volumes.includes(last())) fail(`Error: No such volume: ${last()}`);
  out('[]');
} else if (cmd === 'tag') {
  const [src, dst] = args.slice(1);
  const id = resolve(src);
  if (!id) fail(`Error: No such image: ${src}`);
  state.tags[withTag(dst)] = id;
  save();
} else if (cmd === 'info') {
  out(state.dockerRoot ?? '/');
} else if (cmd === 'build') {
  const context = last();
  const kind = path.basename(option('--file')).replace('.Dockerfile', '');
  const fails = path.join(context, 'build-fails');
  if (fs.existsSync(fails) && (fs.readFileSync(fails, 'utf8').trim() === '' || fs.readFileSync(fails, 'utf8').includes(kind))) fail('the build failed (stand-in)');
  const mode = (file) => (fs.statSync(path.join(context, file)).mode & 0o777).toString(8);
  state.contextModes = { root: mode('.'), 'compose.yaml': mode('compose.yaml'), docker: mode('docker'), 'scripts/up': mode('scripts/up') };
  const version = fs.readFileSync(path.join(context, 'version.txt'), 'utf8').trim();
  const image = fs.existsSync(path.join(context, 'image.json')) ? JSON.parse(fs.readFileSync(path.join(context, 'image.json'), 'utf8')) : {};
  const arg = option('--build-arg');
  const id = `sha256:built-${kind}-${version}`;
  state.images[id] = { kind, version, ...image, revision: image.revision ?? (arg?.startsWith('REVISION=') ? arg.slice(9) : undefined), label: option('--label') };
  state.tags[withTag(option('--tag'))] = id;
  save();
} else if (cmd === 'exec') {
  if (args.includes('busy')) {
    if (!container(args[1])) fail(`Error: No such container: ${args[1]}`);
    if (state.busy) out(state.busy);
    process.exit(state.busyCode ?? 0);
  }
  fail(`the stand-in docker does not know: docker ${args.join(' ')}`, 125);
} else if (cmd === 'run') {
  // docker run --rm [options] <image> [arguments]: the image is the first word after the options.
  const valued = new Set(['--name', '--network', '--user', '--entrypoint', '--volume']);
  let i = 1;
  const options = {};
  while (i < args.length && args[i].startsWith('-')) {
    if (valued.has(args[i])) {
      options[args[i]] = args[i + 1];
      i += 2;
    } else i += 1;
  }
  const image = args[i];
  const rest = args.slice(i + 1).join(' ');
  const id = resolve(image);
  if (!id) fail(`Unable to find image '${image}' locally`);
  if (!/^board-/.test(options['--name'] ?? '')) fail('a container of the deployer without a board- name');
  const none = (v) => v === null || v === undefined;
  if (rest.includes('PRAGMA user_version')) {
    if (state.failRead === 'db') fail('Error: disk I/O error (stand-in)');
    out(none(state.db) ? 'none' : String(state.db));
  } else if (rest.includes('SCHEMA_VERSION')) {
    if (state.failRead === 'schema') fail('Error: no space left on device (stand-in)');
    const s = state.images[id];
    if (s?.schema !== undefined) out(`${s.schema} ${s.lowest ?? 1}`);
  } else if (options['--entrypoint'] === 'cat') {
    out(JSON.stringify({ version: state.provState }));
  } else if (rest.includes('state.json')) {
    if (state.failRead === 'prov') fail('Error (stand-in)');
    out(none(state.provState) ? 'none' : String(state.provState));
  }
} else if (cmd === 'compose' && sub === 'up') {
  const hubId = state.tags['board-hub:latest'];
  const hub = state.images[hubId] ?? {};
  if (!state.volumes.includes('board-hub-data')) state.volumes.push('board-hub-data');
  let health = hub.healthy === false ? 'unhealthy' : 'healthy';
  if (state.db === null || state.db === undefined || hub.schema > state.db) state.db = hub.schema;
  else if (hub.schema < state.db || (hub.lowest ?? 1) > state.db) health = 'unhealthy';
  state.containers['board-hub'] = { image: hubId, health };
  if (state.failReadAfterUp) state.failRead = state.failReadAfterUp;
  const provId = state.tags['board-provisioner:latest'];
  if (provId) {
    const prov = state.images[provId] ?? {};
    state.containers['board-provisioner'] = { image: provId, health: 'none' };
    if (prov.stateVersion !== undefined && (state.provState === null || state.provState === undefined || prov.stateVersion > state.provState)) state.provState = prov.stateVersion;
  }
  save();
} else {
  fail(`the stand-in docker does not know: docker ${args.join(' ')}`, 125);
}
