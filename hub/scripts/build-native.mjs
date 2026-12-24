// Builds the hub's parts written in Rust: the web front (crates/front) and the program that draws a
// picture (crates/pictures), which the hub starts from where Cargo puts them, and the addon (crates/node),
// which goes where src/native.ts loads it from, native/tilee.node. Cargo builds only what changed, so this
// takes a moment when nothing did. With NATIVE_BUILT=1 it builds nothing: on GitHub one job builds them
// for all (.github/actions/native), and the others need no Rust.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const native = fileURLToPath(new URL('../native', import.meta.url));

if (process.env.NATIVE_BUILT === '1') {
  if (fs.existsSync(path.join(native, 'tilee.node'))) process.exit(0);
  console.error('NATIVE_BUILT says that the parts of the hub written in Rust are built, but hub/native/tilee.node is missing.');
  process.exit(1);
}

const { status, error } = spawnSync('cargo', ['build', '--release', '--locked', '--package', 'tilee-front', '--package', 'tilee-pictures', '--package', 'tilee-node'], { cwd: root, stdio: 'inherit' });
if (error?.code === 'ENOENT') {
  console.error('Parts of the hub are written in Rust, and there is no cargo here: install it with rustup (https://rustup.rs), then run this again. docs/architecture/08-concepts.md says more.');
  process.exit(1);
}
if (error) throw error;
if (status !== 0) process.exit(status ?? 1);

const library = process.platform === 'darwin' ? 'libtilee_node.dylib' : 'libtilee_node.so';
const built = path.join(process.env.CARGO_TARGET_DIR ?? path.join(root, 'target'), 'release', library);
fs.mkdirSync(native, { recursive: true });
// Beside it and then in its place: a hub that runs keeps the file it has loaded.
const beside = path.join(native, `.tilee-${process.pid}.node`);
fs.copyFileSync(built, beside);
fs.renameSync(beside, path.join(native, 'tilee.node'));
