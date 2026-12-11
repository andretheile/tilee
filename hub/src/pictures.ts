// A picture given from a workspace, decoded to its pixels and encoded anew. What the hub serves as
// a picture is always bytes this encoder wrote, never the bytes that came: no chunk, segment or
// bitstream of the giver's, no zip in a PNG, no script in a comment, no colour profile, no EXIF.
//
// This module loads `sharp` (an exact version in hub/package.json, with its own prebuilt libvips), and
// only the process that draws one picture loads it (picture-child.ts, started for each picture by
// picture-lane.ts with an empty environment and the limits a process can have): never the hub's own
// process, which holds the database, the hub's secret and the bot's token. Of everything libvips could
// read, only four loaders are open: PNG, JPEG, WebP and GIF, each from memory (`sharp.block`; SVG,
// TIFF, HEIF, PDF and every other loader are blocked). A file is told by its first bytes before
// libvips sees it, and libvips must agree. Its bounds (picture-rules.ts) are checked before a pixel
// is allocated and again on what the decoding gave.

import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import sharp, { type Metadata, type OutputInfo, type Sharp } from 'sharp';
import { countFrames, countParts, OPEN_LOADERS, overBound, PICTURE_BOUNDS, PICTURE_TYPES, sniffPicture, statedSize, type PictureKind, type PictureOutcome, type PictureTask } from './picture-rules.ts';

export * from './picture-rules.ts';

/**
 * Once per process, before any picture: no cache of operations, one thread of libvips, and every
 * loader blocked but the four.
 */
sharp.cache(false);
sharp.concurrency(1);
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({ operation: [...OPEN_LOADERS] });

/** What the encoder writes for each kind: the same kind, with settings that are quick for the largest picture the bounds allow. */
function encode(pipeline: Sharp, kind: PictureKind, animated: boolean): Sharp {
  switch (kind) {
    case 'png':
      return pipeline.png({ compressionLevel: 6, adaptiveFiltering: false, palette: false });
    case 'jpeg':
      return pipeline.jpeg({ quality: 90, mozjpeg: false, progressive: false });
    case 'webp':
      // A still picture with effort 2: with 0, libwebp cannot encode a large one at this quality (its
      // first partition overflows: "unable to encode" for 6,000 x 4,000 on the test machine).
      return animated ? pipeline.webp({ quality: 80, effort: 0, smartSubsample: false }) : pipeline.webp({ quality: 90, effort: 2, smartSubsample: false });
    case 'gif':
      return pipeline.gif({ effort: 1, dither: 0, reuse: true });
  }
}

/**
 * Decodes `task.input` to its pixels and encodes them anew into `task.output`. The bounds are looked
 * at three times: frames counted from the file's blocks, the header as libvips reads it (before a
 * pixel is allocated), and what the decoding gave (the output's own size and frames).
 */
export async function reencodePicture(task: PictureTask): Promise<PictureOutcome> {
  const started = performance.now();
  const msLeft = task.ms ?? PICTURE_BOUNDS.ms;
  const input = await fs.promises.readFile(task.input);
  const kind = sniffPicture(input);
  if (!kind) return { ok: false, refusal: 'not_picture' };
  let counted: number | null = 1;
  if (kind === 'gif' || kind === 'webp') {
    counted = countFrames(kind, input, PICTURE_BOUNDS.frames);
    if (counted !== null && counted > PICTURE_BOUNDS.frames) return { ok: false, refusal: 'frames', found: counted };
  }
  const parts = countParts(kind, input, PICTURE_BOUNDS.parts);
  if (parts !== null && parts > PICTURE_BOUNDS.parts) return { ok: false, refusal: 'parts', found: parts };
  const stated = statedSize(kind, input);
  const statedOver = stated ? overBound(stated.width, stated.height, counted ?? 1) : null;
  if (statedOver && statedOver.refusal !== 'invalid') return { ok: false, ...statedOver };
  // The header, as libvips reads it: no pixel yet.
  let header: Metadata;
  try {
    header = await sharp(input, { failOn: 'warning', limitInputPixels: false }).metadata();
  } catch {
    return { ok: false, refusal: 'invalid' };
  }
  if (header.format !== kind || !header.width || !header.height) return { ok: false, refusal: 'invalid' };
  const frames = kind === 'gif' || kind === 'webp' ? Math.max(1, header.pages ?? 1) : 1;
  const before = overBound(header.width, header.pageHeight ?? header.height, frames);
  if (before) return { ok: false, ...before };

  const animated = frames > 1;
  const seconds = Math.max(1, Math.floor((msLeft - (performance.now() - started)) / 1000));
  let pipeline = sharp(input, {
    failOn: 'warning',
    // libvips refuses again what is larger, whatever the header said: all frames of an animation, one otherwise.
    limitInputPixels: animated ? PICTURE_BOUNDS.totalPixels : PICTURE_BOUNDS.framePixels,
    sequentialRead: true,
    animated,
  }).timeout({ seconds });
  // A still picture is turned as its EXIF says, then EXIF goes with all the rest (no keepMetadata).
  if (!animated) pipeline = pipeline.rotate();
  pipeline = encode(pipeline, kind, animated);

  let encoded: { data: Buffer; info: OutputInfo };
  try {
    encoded = await pipeline.toBuffer({ resolveWithObject: true });
  } catch (error) {
    // libvips' own time limit stopped it (its message says "timeout"); the process that draws is ended at the hub's in any case.
    const message = String((error as Error)?.message ?? '');
    if (/timeout/i.test(message)) return { ok: false, refusal: 'time' };
    if (/pixel limit/i.test(message)) return { ok: false, refusal: animated ? 'total_pixels' : 'frame_pixels' };
    if (/out of memory|cannot allocate|memory allocation/i.test(message)) return { ok: false, refusal: 'memory' };
    return { ok: false, refusal: 'invalid' };
  }
  const { data, info } = encoded;
  // What the decoding gave, not what a header said.
  const outFrames = Math.max(1, info.pages ?? 1);
  const after = overBound(info.width, info.pageHeight ?? Math.floor(info.height / outFrames), outFrames);
  if (after) return { ok: false, ...after };
  if (sniffPicture(data) !== kind) return { ok: false, refusal: 'invalid' };
  if (data.length > task.maxBytes) return { ok: false, refusal: 'size', found: data.length };
  await fs.promises.writeFile(task.output, data, { mode: 0o600, flag: 'wx' });
  return {
    ok: true,
    kind,
    type: PICTURE_TYPES[kind],
    width: info.width,
    height: info.pageHeight ?? Math.floor(info.height / outFrames),
    frames: outFrames,
    size: data.length,
    ms: performance.now() - started,
  };
}
