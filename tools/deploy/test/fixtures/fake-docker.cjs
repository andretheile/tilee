// A stand-in for the docker command, for tools/deploy/test: it keeps images, tags, containers and
// volumes in docker-state.json beside it and notes every call in docker-calls.jsonl. It knows only
// what the deployer and the test repository's stand-in scripts ask:
//   image inspect, container inspect, volume inspect, tag, image rm, build, exec … tilee-hub admin busy,
//   run --rm … (the deployer's reads of the database, the schema and the provisioner's state),
//   compose up (what scripts/up does: the hub and the provisioner start from their :latest images,
//   the hub migrates the database to its schema, and does not get healthy on one it cannot read).
// What an image of a commit does comes from that commit's tree: image.json (schema, lowest,
// stateVersion, healthy, revision) and build-fails (the kinds that fail after their build stage, or
// all when empty). A build
// notes the modes of the context's files. docker-state.json's failRead names a read that fails
// ("db", "prov"); failReadAfterUp sets it at the next compose up.
//
// A build is the classic builder's: it prints "Step i/n : …" and " ---> <id>" lines and keeps an
// untagged image of every step (step: true), their ids made from the kind and the step's input, so
// that a step whose input did not change is taken from the cache ("Using cache") while its image
// is there. image rm removes a tag, or an untagged image by its id; the image itself goes when no
// tag names it and no container uses it, and with it its untagged parents unless --no-prune, as
// Docker does.
'use strict';
const crypto = require('node:crypto');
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
const short = (ref) => /^[0-9a-f]{12}$/.test(ref) && Object.keys(state.images).find((id) => id.startsWith(`sha256:${ref}`));
const resolve = (ref) => (state.images[ref] ? ref : (short(ref) || (state.tags[withTag(ref)] ?? null)));
const tagsOf = (id) => Object.keys(state.tags).filter((t) => state.tags[t] === id);
const inUse = (id) => Object.values(state.containers).some((c) => c.image === id);
/** Removes an image no tag names and no container uses; then its untagged parents, unless noPrune. */
const removeImage = (id, noPrune) => {
  while (id && state.images[id] && tagsOf(id).length === 0 && !inUse(id)) {
    const parent = state.images[id].parent;
    delete state.images[id];
    if (noPrune) break;
    id = parent;
  }
};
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
  out((option('-f') ?? '').includes('RepoTags') ? String(tagsOf(id).length) : id);
} else if (cmd === 'image' && sub === 'rm') {
  const noPrune = args.includes('--no-prune');
  const ref = last();
  const byId = short(ref);
  if (byId) {
    if (tagsOf(byId).length > 0 || inUse(byId)) fail(`Error response from daemon: conflict: unable to delete ${ref} (must be forced)`);
    removeImage(byId, noPrune);
  } else {
    const tag = withTag(ref);
    const id = state.tags[tag];
    if (!id) fail(`Error: No such image: ${tag}`);
    if (tagsOf(id).length === 1 && inUse(id)) fail(`Error response from daemon: conflict: unable to delete ${tag} (must be forced) - container is using its referenced image`);
    delete state.tags[tag];
    removeImage(id, noPrune);
  }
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
  const failing = fs.existsSync(fails) && (fs.readFileSync(fails, 'utf8').trim() === '' || fs.readFileSync(fails, 'utf8').includes(kind));
  const mode = (file) => (fs.statSync(path.join(context, file)).mode & 0o777).toString(8);
  state.contextModes = { root: mode('.'), 'compose.yaml': mode('compose.yaml'), docker: mode('docker'), 'scripts/up': mode('scripts/up') };
  const version = fs.readFileSync(path.join(context, 'version.txt'), 'utf8').trim();
  const image = fs.existsSync(path.join(context, 'image.json')) ? JSON.parse(fs.readFileSync(path.join(context, 'image.json'), 'utf8')) : {};
  const arg = option('--build-arg');
  // The steps, as the classic builder takes them: a build stage (a step that is the same for every
  // version, then two of this version) and the image's own stage (one the same for every version,
  // one of this version), each from the base image; the build stage's end is no parent of the image.
  const stages = [
    ['FROM node AS build', [['RUN install', 'install'], ['COPY src', `src ${version}`], ['RUN build', `build ${version}`]]],
    ['FROM node', [['ENV', 'env'], ['COPY --from=build', `copy ${version}`]]],
  ];
  const total = stages.reduce((n, [, list]) => n + 1 + list.length, 0) + 1;
  let n = 0;
  let parent = null;
  for (const [from, list] of stages) {
    out(`Step ${++n}/${total} : ${from}`);
    out(' ---> 4d00acb4bcc4');
    parent = null;
    for (const [text, input] of list) {
      const step = `sha256:${crypto.createHash('sha256').update(`${kind} ${parent} ${input}`).digest('hex')}`;
      out(`Step ${++n}/${total} : ${text}`);
      out(state.images[step] ? ' ---> Using cache' : ` ---> Running in ${'c'.repeat(12)}`);
      state.images[step] = state.images[step] ?? { step: true, kind, parent, input };
      out(` ---> ${step.slice(7, 19)}`);
      parent = step;
    }
    // A build that fails does so after its build stage, which it keeps.
    if (failing) {
      save();
      fail('the build failed (stand-in)');
    }
  }
  out(`Step ${total}/${total} : LABEL org.opencontainers.image.revision`);
  const id = `sha256:built-${kind}-${version}`;
  state.images[id] = { kind, version, ...image, parent, revision: image.revision ?? (arg?.startsWith('REVISION=') ? arg.slice(9) : undefined), label: option('--label') };
  state.tags[withTag(option('--tag'))] = id;
  out(`Successfully built ${id.slice(7)}`);
  save();
} else if (cmd === 'exec') {
  if (args.includes('busy')) {
    if (!container(args[1])) fail(`Error: No such container: ${args[1]}`);
    if (args[2] !== (state.hubProgram ?? 'tilee-hub')) fail(`OCI runtime exec failed: exec: "${args[2]}": executable file not found in $PATH`, 127);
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
  if (rest === 'tilee-hub data-versions') {
    if (state.failRead === 'db') fail('Error: disk I/O error (stand-in)');
    const { schema, lowest } = state.images[id] ?? {};
    if (schema === undefined) fail('exec: "tilee-hub": executable file not found in $PATH', 127);
    out(`${none(state.db) || !options['--volume'] ? 'none' : state.db} ${schema} ${lowest ?? 1}`);
  } else if (options['--entrypoint'] === 'cat') {
    out(JSON.stringify({ version: state.provState }));
  } else if (rest.includes('state.json')) {
    if (state.failRead === 'prov') fail('Error (stand-in)');
    out(none(state.provState) ? 'none' : JSON.stringify({ version: state.provState }));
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
