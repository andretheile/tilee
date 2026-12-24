// What the hub knows of a picture given from a workspace: its kind by its first bytes, the bounds, and the
// sentences of a refusal. A program of its own draws the picture (crates/pictures, started by
// picture-lane.ts); no other code of the hub ever looks into one.

export type PictureKind = 'png' | 'jpeg' | 'webp' | 'gif';

/** The bounds of a picture the hub takes from a workspace. */
export const PICTURE_BOUNDS = {
  /** Pixels of one frame. */
  framePixels: 24_000_000,
  /** Frames of an animated picture. */
  frames: 200,
  /** Pixels of all frames together. */
  totalPixels: 100_000_000,
  /** The decoding and encoding together. */
  ms: 10_000,
  /** What the program that draws one picture may take of memory. The largest within the bounds needs 300 MB. */
  memoryBytes: 512 * 1024 * 1024,
} as const;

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

/** Why a file is no picture. */
export type PictureRefusal = 'not_picture' | 'invalid' | 'frame_pixels' | 'frames' | 'total_pixels' | 'size' | 'time' | 'memory' | 'unavailable';

export type PictureOutcome =
  | { ok: true; type: string; width: number; height: number; frames: number; size: number }
  | { ok: false; refusal: PictureRefusal; found?: number };

/** The sentence for a refusal, as the giver is told it (in English, as every answer of the API). */
export function refusalSentence(refusal: PictureRefusal, found?: number, maxBytes = 20 * 1024 * 1024): string {
  const mp = (pixels: number | undefined) => (pixels === undefined ? '' : `${(pixels / 1_000_000).toFixed(1)} megapixels`);
  switch (refusal) {
    case 'not_picture':
      return 'it is not a PNG, JPEG, WebP or GIF picture';
    case 'invalid':
      return 'it could not be read as the PNG, JPEG, WebP or GIF picture it starts as';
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

export interface PictureTask {
  /** The file as it came (on disk: the main loop never holds it). */
  input: string;
  /** Where the picture encoded anew is written (mode 600, a new file). */
  output: string;
  kind: PictureKind;
  /** The largest file the hub keeps. */
  maxBytes: number;
}
