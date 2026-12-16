// What a text that others read may not hold: an email address, and a string shaped like a key or a
// token. The hub scans a copy for the library with it (hub/src/library-check.ts), and a playbook is
// checked with it (playbook.ts). No imports: Node runs it as it is in the hub's image and in a
// workspace's.

const LOCAL_CHAR = /[A-Za-z0-9._%+-]/;
const DOMAIN_CHAR = /[A-Za-z0-9.-]/;
/** A domain with a top level of letters; a package's version on a CDN (`chart.js@4.4.1`) has none. */
const DOMAIN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$/;

/**
 * Where an email address starts in a text, at most `max` of them: a local part, `@`, a domain with a
 * top level of letters, not followed by a `/` (`npm/x@1.2.3-beta.ab/dist`). Found from each `@`
 * outwards, at most 64 characters to the left and 253 to the right, so that a long run of letters
 * cannot make it slow.
 */
export function emailOffsets(text: string, max: number): number[] {
  const found: number[] = [];
  for (let at = text.indexOf('@'); at !== -1 && found.length < max; at = text.indexOf('@', at + 1)) {
    let start = at;
    while (start > 0 && at - start < 64 && LOCAL_CHAR.test(text[start - 1]!)) start--;
    if (start === at) continue;
    let end = at + 1;
    while (end < text.length && end - at <= 253 && DOMAIN_CHAR.test(text[end]!)) end++;
    let domain = text.slice(at + 1, end);
    // A full stop at the end is the sentence's, not the domain's.
    while (domain.endsWith('.') || domain.endsWith('-')) domain = domain.slice(0, -1);
    const after = text[at + 1 + domain.length] ?? '';
    if (!DOMAIN.test(domain) || after === '/') continue;
    found.push(start);
  }
  return found;
}

/** Shapes of keys and tokens that are not ordinary code. */
export const KEY_SHAPES: readonly RegExp[] = [
  // The hub's own (model-names.ts, looksPrivate): a typical key prefix.
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}/,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
];

/** The hub's own (looksPrivate): a long run of letters and digits; it is a token when `isTokenRun` says so. */
export const LONG_RUN = /[A-Za-z0-9_\-+=]{32,}/;

/** A long run with both letters and digits in it, such as a token. */
export function isTokenRun(run: string): boolean {
  return /\d/.test(run) && /[a-z]/i.test(run);
}
