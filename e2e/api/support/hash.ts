import { createHash } from 'node:crypto';

/** The SHA-256 of a text, in hex: what a server keeps of a secret, and the name of a text it keeps. */
export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
