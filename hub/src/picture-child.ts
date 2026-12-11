// The process that draws one picture given from a workspace. The hub's
// picture lane (picture-lane.ts) starts one for each picture, with an empty environment and the limits
// a process can have, and gives it only the paths in and out and the bounds:
//
//   node picture-child.js <input> <output> <max bytes> <ms left>   one picture; its outcome as one
//                                                                    line of JSON on stdout
//   node picture-child.js --check                                   whether the decoder loads: its
//                                                                    versions as one line of JSON
//
// It loads `sharp` (pictures.ts) and nothing of the hub's: no database, no secret, no token is in this
// process, so that a fault of a decoder that a hostile file reaches finds nothing of them to copy.

import sharp from 'sharp';
import { OPEN_LOADERS, reencodePicture } from './pictures.ts';

const args = process.argv.slice(2);

async function main(): Promise<number> {
  if (args[0] === '--check') {
    process.stdout.write(`${JSON.stringify({ ok: true, sharp: sharp.versions.sharp, vips: sharp.versions.vips, loaders: OPEN_LOADERS })}\n`);
    return 0;
  }
  const [input, output, maxBytes, ms] = args;
  if (!input || !output || !maxBytes || !/^\d+$/.test(maxBytes) || !ms || !/^\d+$/.test(ms)) return 2;
  const outcome = await reencodePicture({ input, output, maxBytes: Number(maxBytes), ms: Number(ms) });
  process.stdout.write(`${JSON.stringify(outcome)}\n`);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    // What the decoder could not load or read: nothing of its message goes out (it may hold the file's text).
    process.exitCode = 3;
  },
);
