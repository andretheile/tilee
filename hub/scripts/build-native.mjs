// Builds the hub's parts written in Rust: the web front (crates/front) and the program that draws a
// picture (crates/pictures), which the hub starts from where Cargo puts them, and the addon (crates/node),
// which goes where src/native.ts loads it from, native/tilee.node. With them it builds the provisioner
// (crates/provisioner), which the tests from outside start beside a hub, and the gallery's program
// (crates/gallery), from which tests have the starters (gallery/starters.mjs). Cargo builds only what changed,
// so this takes a moment when nothing did. With NATIVE_BUILT=1 it builds nothing: on GitHub one job builds them
// for all (.github/actions/native), and the others need no Rust.
//
// With TILEE_TRIAL=new it is the hub in Rust that the tests from outside want (e2e/api/README.md), and of the
// hub only its program is built: without link-time optimization, which more than halves the wait. With
// TILEE_RUNNER=new it also builds the workspace's runner in Rust, for the tests of a workspace (e2e/workspace).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const native = fileURLToPath(new URL('../native', import.meta.url));

const isNew = process.env.TILEE_TRIAL === 'new';
const runner = process.env.TILEE_RUNNER === 'new' ? ['tilee-runner', 'tilee-workspace'] : [];
const programs = path.join(process.env.CARGO_TARGET_DIR ?? path.join(root, 'target'), 'release');

if (process.env.NATIVE_BUILT === '1') {
  const needed = [isNew ? path.join(programs, 'tilee-trial') : path.join(native, 'tilee.node'), ...['tilee-gallery', ...runner].map((name) => path.join(programs, name))];
  const missing = needed.filter((file) => !fs.existsSync(file));
  if (missing.length === 0) process.exit(0);
  console.error(`NATIVE_BUILT says that the parts written in Rust are built, but ${missing.join(' and ')} is missing.`);
  process.exit(1);
}

const packages = ['tilee-provisioner', 'tilee-gallery', ...(isNew ? ['tilee-trial'] : ['tilee-front', 'tilee-pictures', 'tilee-node']), ...runner];
const env = isNew ? { CARGO_PROFILE_RELEASE_LTO: 'off', CARGO_PROFILE_RELEASE_CODEGEN_UNITS: '16', ...process.env } : process.env;
const { status, error } = spawnSync('cargo', ['build', '--release', '--locked', ...packages.flatMap((name) => ['--package', name])], { cwd: root, stdio: 'inherit', env });
if (error?.code === 'ENOENT') {
  console.error('Parts of the hub are written in Rust, and there is no cargo here: install it with rustup (https://rustup.rs), then run this again. docs/architecture/08-concepts.md says more.');
  process.exit(1);
}
if (error) throw error;
if (status !== 0) process.exit(status ?? 1);
if (isNew) process.exit(0);

const library = process.platform === 'darwin' ? 'libtilee_node.dylib' : 'libtilee_node.so';
const built = path.join(programs, library);
fs.mkdirSync(native, { recursive: true });
// Beside it and then in its place: a hub that runs keeps the file it has loaded.
const beside = path.join(native, `.tilee-${process.pid}.node`);
fs.copyFileSync(built, beside);
fs.renameSync(beside, path.join(native, 'tilee.node'));
