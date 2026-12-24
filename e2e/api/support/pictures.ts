// Pictures: plain ones made here, and one of each kind as Chrome's own encoders wrote it.

import fs from 'node:fs';
import sharp from 'sharp';

/** A PNG of one colour. */
export function plainPicture(width = 8, height = 8, color = '#1e78c8'): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

const encoded = (name: string): Buffer => fs.readFileSync(new URL(`./pictures/${name}`, import.meta.url));

/** 64 × 48, from the encoders of a browser. */
export const ENCODED = { png: encoded('small.png'), jpeg: encoded('small.jpg'), webp: encoded('small.webp') };
