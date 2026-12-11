// What the hub knows of a picture given from a workspace before and after it is drawn anew, without
// the decoder: its kind by its first bytes, its frames and its
// parts counted by walking its blocks, the size its header states, the bounds, and the sentences of a
// refusal. The hub's own process uses this and never loads the decoder: the drawing is done by a
// process of its own for each picture (picture-child.ts, started by picture-lane.ts), which alone
// loads `sharp` (pictures.ts).

export type PictureKind = 'png' | 'jpeg' | 'webp' | 'gif';

export const PICTURE_TYPES: Readonly<Record<PictureKind, string>> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

/** The bounds of a picture the hub takes from a workspace. */
export const PICTURE_BOUNDS = {
  /** Pixels of one frame. */
  framePixels: 24_000_000,
  /** Frames of an animated picture. */
  frames: 200,
  /** Pixels of all frames together. */
  totalPixels: 100_000_000,
  /**
   * Parts of a file besides its pixel data (a PNG's chunks but IDAT, a JPEG's segments before its
   * scan, a WebP's chunks but its frames, a GIF's extensions): no picture needs more, and libpng spends
   * a minute on a PNG of 1.7 million empty chunks while it reads the header, where no time
   * limit of libvips reaches.
   */
  parts: 2_000,
  /** The decoding and encoding together. */
  ms: 10_000,
  /**
   * The resident memory of the process that draws one picture (its own, measured as its own: the
   * hub's is apart). Beyond it the process is ended and the picture refused.
   */
  memoryBytes: 768 * 1024 * 1024,
} as const;

/** libvips' loaders that stay open: the four kinds, from memory. Every other loader is blocked. */
export const OPEN_LOADERS = ['VipsForeignLoadPngBuffer', 'VipsForeignLoadJpegBuffer', 'VipsForeignLoadWebpBuffer', 'VipsForeignLoadNsgifBuffer'] as const;

/** The kind of picture by its first bytes, or null. */
export function sniffPicture(bytes: Uint8Array): PictureKind | null {
  const at = (i: number) => bytes[i] ?? -1;
  const ascii = (from: number, text: string) => [...text].every((ch, i) => at(from + i) === ch.charCodeAt(0));
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => at(i) === b)) return 'png';
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'jpeg';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'webp';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'gif';
  return null;
}

/**
 * The frames of a GIF (its images) or of a WebP (its ANMF chunks, or 1), counted by walking the
 * file's blocks without reading their content, and only up to `limit + 1`: a GIF of 1.4 million
 * frames is refused here, before libvips scans it. Null when the walk does not fit
 * the format (libvips then says what it says).
 */
export function countFrames(kind: 'gif' | 'webp', bytes: Uint8Array, limit: number): number | null {
  if (kind === 'webp') {
    let frames = 0;
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const fourcc = String.fromCharCode(bytes[pos]!, bytes[pos + 1]!, bytes[pos + 2]!, bytes[pos + 3]!);
      const size = (bytes[pos + 4]! | (bytes[pos + 5]! << 8) | (bytes[pos + 6]! << 16)) + bytes[pos + 7]! * 0x1000000;
      if (fourcc === 'ANMF' && ++frames > limit) return frames;
      pos += 8 + size + (size % 2);
    }
    return Math.max(frames, 1);
  }
  // GIF: header 6, logical screen 7, its colour table, then blocks until the trailer.
  if (bytes.length < 13) return null;
  let pos = 13;
  const flags = bytes[10]!;
  if (flags & 0x80) pos += 3 * (1 << ((flags & 0x07) + 1));
  let frames = 0;
  const subBlocks = (): boolean => {
    for (;;) {
      if (pos >= bytes.length) return false;
      const size = bytes[pos]!;
      pos += 1 + size;
      if (size === 0) return true;
    }
  };
  while (pos < bytes.length) {
    const block = bytes[pos]!;
    if (block === 0x3b) return frames;
    if (block === 0x21) {
      pos += 2;
      if (!subBlocks()) return frames;
    } else if (block === 0x2c) {
      if (++frames > limit) return frames;
      if (pos + 10 > bytes.length) return frames;
      const local = bytes[pos + 9]!;
      pos += 10;
      if (local & 0x80) pos += 3 * (1 << ((local & 0x07) + 1));
      pos += 1; // the LZW code size
      if (!subBlocks()) return frames;
    } else return null;
  }
  return frames;
}

/**
 * The parts of a file besides its pixel data, counted by walking its structure without reading their
 * content, and only up to `limit + 1` (PICTURE_BOUNDS.parts): a PNG's chunks other than IDAT, a
 * JPEG's segments up to its first scan, a WebP's chunks other than its frames (ANMF, VP8, VP8L), a
 * GIF's extension blocks. Null when the walk does not fit the format.
 */
export function countParts(kind: PictureKind, bytes: Uint8Array, limit: number): number | null {
  let parts = 0;
  if (kind === 'png') {
    let pos = 8;
    while (pos + 8 <= bytes.length) {
      const length = ((bytes[pos]! << 24) >>> 0) + (bytes[pos + 1]! << 16) + (bytes[pos + 2]! << 8) + bytes[pos + 3]!;
      const type = String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!, bytes[pos + 6]!, bytes[pos + 7]!);
      if (type !== 'IDAT' && ++parts > limit) return parts;
      if (type === 'IEND') return parts;
      pos += 12 + length;
    }
    return parts;
  }
  if (kind === 'jpeg') {
    let pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xff) return null;
      const marker = bytes[pos + 1]!;
      if (marker === 0xff) {
        pos += 1;
        continue;
      }
      if (++parts > limit) return parts;
      if (marker === 0xda || marker === 0xd9) return parts;
      if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        pos += 2;
        continue;
      }
      pos += 2 + ((bytes[pos + 2]! << 8) | bytes[pos + 3]!);
    }
    return parts;
  }
  if (kind === 'webp') {
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const fourcc = String.fromCharCode(bytes[pos]!, bytes[pos + 1]!, bytes[pos + 2]!, bytes[pos + 3]!);
      const size = (bytes[pos + 4]! | (bytes[pos + 5]! << 8) | (bytes[pos + 6]! << 16)) + bytes[pos + 7]! * 0x1000000;
      if (!['ANMF', 'VP8 ', 'VP8L'].includes(fourcc) && ++parts > limit) return parts;
      pos += 8 + size + (size % 2);
    }
    return parts;
  }
  // GIF: the extension blocks before and between its frames.
  if (bytes.length < 13) return null;
  let pos = 13;
  const flags = bytes[10]!;
  if (flags & 0x80) pos += 3 * (1 << ((flags & 0x07) + 1));
  const skipSubBlocks = (): boolean => {
    for (;;) {
      if (pos >= bytes.length) return false;
      const size = bytes[pos]!;
      pos += 1 + size;
      if (size === 0) return true;
    }
  };
  while (pos < bytes.length) {
    const block = bytes[pos]!;
    if (block === 0x3b) return parts;
    if (block === 0x21) {
      if (++parts > limit) return parts;
      pos += 2;
      if (!skipSubBlocks()) return parts;
    } else if (block === 0x2c) {
      if (pos + 10 > bytes.length) return parts;
      const local = bytes[pos + 9]!;
      pos += 10;
      if (local & 0x80) pos += 3 * (1 << ((local & 0x07) + 1));
      pos += 1;
      if (!skipSubBlocks()) return parts;
    } else return null;
  }
  return parts;
}

/**
 * The size a PNG's or a WebP's header states, read from its fixed place without any decoder (null
 * for the other kinds, whose header libvips reads): a PNG of 20,000 x 20,000 is refused by its
 * header alone, before libvips is asked anything.
 */
export function statedSize(kind: PictureKind, bytes: Uint8Array): { width: number; height: number } | null {
  const u32be = (i: number) => ((bytes[i]! << 24) >>> 0) + (bytes[i + 1]! << 16) + (bytes[i + 2]! << 8) + bytes[i + 3]!;
  if (kind === 'png' && bytes.length >= 24 && String.fromCharCode(...bytes.subarray(12, 16)) === 'IHDR') return { width: u32be(16), height: u32be(20) };
  if (kind === 'webp' && bytes.length >= 30 && String.fromCharCode(...bytes.subarray(12, 16)) === 'VP8X') {
    const u24 = (i: number) => bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16);
    return { width: u24(24) + 1, height: u24(27) + 1 };
  }
  return null;
}

/** Why a file is no picture. */
export type PictureRefusal = 'not_picture' | 'invalid' | 'parts' | 'frame_pixels' | 'frames' | 'total_pixels' | 'size' | 'time' | 'memory' | 'unavailable';

export type PictureOutcome =
  | { ok: true; kind: PictureKind; type: string; width: number; height: number; frames: number; size: number; ms: number }
  | { ok: false; refusal: PictureRefusal; found?: number };

/** The sentence for a refusal, as the giver is told it (in English, as every answer of the API). */
export function refusalSentence(refusal: PictureRefusal, found?: number, maxBytes = 20 * 1024 * 1024): string {
  const mp = (pixels: number | undefined) => (pixels === undefined ? '' : `${(pixels / 1_000_000).toFixed(1)} megapixels`);
  switch (refusal) {
    case 'not_picture':
      return 'it is not a PNG, JPEG, WebP or GIF picture';
    case 'invalid':
      return 'it could not be read as the PNG, JPEG, WebP or GIF picture it starts as';
    case 'parts':
      return `it has more than ${PICTURE_BOUNDS.parts.toLocaleString('en')} parts besides its pixels (chunks, segments or extensions); no picture needs that many`;
    case 'frame_pixels':
      return `a frame of it has ${found ? mp(found) : 'more megapixels than that'}; a picture has at most ${PICTURE_BOUNDS.framePixels / 1_000_000} megapixels a frame`;
    case 'frames':
      return `it has ${found !== undefined && found <= PICTURE_BOUNDS.frames + 1 ? `more than ${PICTURE_BOUNDS.frames}` : found} frames; an animated picture has at most ${PICTURE_BOUNDS.frames}`;
    case 'total_pixels':
      return `its frames have ${found ? mp(found) : 'more megapixels than that'} together; an animated picture has at most ${PICTURE_BOUNDS.totalPixels / 1_000_000} megapixels over all its frames`;
    case 'size':
      return `encoded anew it would be larger than ${Math.round(maxBytes / (1024 * 1024))} MB`;
    case 'time':
      return `decoding and encoding it anew took longer than ${PICTURE_BOUNDS.ms / 1000} seconds`;
    case 'memory':
      return `decoding and encoding it anew needed more memory than the hub gives one picture (${Math.round(PICTURE_BOUNDS.memoryBytes / (1024 * 1024))} MB)`;
    case 'unavailable':
      return 'this server cannot draw pictures now: the program that draws them anew could not be started';
  }
}

/** The bound that `width` x `frameHeight` x `frames` passes, or the first it does not. */
export function overBound(width: number, frameHeight: number, frames: number): { refusal: PictureRefusal; found: number } | null {
  const frame = width * frameHeight;
  if (!(width > 0 && frameHeight > 0 && frames > 0)) return { refusal: 'invalid', found: 0 };
  if (frame > PICTURE_BOUNDS.framePixels) return { refusal: 'frame_pixels', found: frame };
  if (frames > PICTURE_BOUNDS.frames) return { refusal: 'frames', found: frames };
  if (frame * frames > PICTURE_BOUNDS.totalPixels) return { refusal: 'total_pixels', found: frame * frames };
  return null;
}

export interface PictureTask {
  /** The file as it came (on disk: the main loop never holds it). */
  input: string;
  /** Where the picture encoded anew is written (mode 600, a new file). */
  output: string;
  /** The largest file the hub keeps. */
  maxBytes: number;
  /** The time left for the drawing, in milliseconds (PICTURE_BOUNDS.ms unless given). */
  ms?: number;
}
