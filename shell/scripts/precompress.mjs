// Build-time pre-compression for static shell assets.
// Emits `.br`, `.gz`, and (on Node builds with zstd) `.zst` siblings beside compressible files in
// `shell/dist/` so the hub serves compressed assets with zero runtime CPU cost.
// `index.html` is intentionally excluded because hub/src/static.ts mutates it per request with
// visitor-scoped CSP frame hosts and serves it with Cache-Control: no-store.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

const shellDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(shellDir, 'dist');

const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.json', '.map', '.svg', '.txt', '.webmanifest']);
const MIN_BYTES = 512;
const HAS_ZSTD = typeof zlib.zstdCompressSync === 'function';

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

const files = await walk(distDir);
let written = 0;

for (const file of files) {
  const rel = path.relative(distDir, file);
  if (rel === 'index.html') continue;
  const ext = path.extname(file).toLowerCase();
  if (!COMPRESSIBLE.has(ext)) continue;

  const raw = await fs.readFile(file);
  if (raw.byteLength < MIN_BYTES) continue;

  const br = zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
    },
  });
  if (br.byteLength < raw.byteLength) {
    await fs.writeFile(`${file}.br`, br);
    written++;
  }

  const gz = zlib.gzipSync(raw, { level: 9 });
  if (gz.byteLength < raw.byteLength) {
    await fs.writeFile(`${file}.gz`, gz);
    written++;
  }

  if (HAS_ZSTD) {
    const levelParam = zlib.constants.ZSTD_c_compressionLevel;
    const zst = zlib.zstdCompressSync(raw, levelParam !== undefined ? { params: { [levelParam]: 11 } } : undefined);
    if (zst.byteLength < raw.byteLength) {
      await fs.writeFile(`${file}.zst`, zst);
      written++;
    }
  }
}

console.log(`Pre-compressed ${written} asset variants in ${path.relative(process.cwd(), distDir) || 'dist'}`);
