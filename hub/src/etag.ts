// ETags (RFC 9110) of what the hub answers, and of the tiles' documents by what they are made of.
//
// The hub compresses nothing itself. The files of the page's build are compressed when it is built, and the
// web front sends them. A tile's document is compressed by the front, which also keeps it so
// (crates/front/src/documents.rs): the hub names the document's version in its ETag, and answers 304 when
// the front or the browser holds that version. Never compressed: an answer under /api/, the page's HTML,
// an event stream, a picture, a site's file, a refusal.

import { createHash } from 'node:crypto';

/** How many versions are remembered by what their documents are made of. */
const VERSIONS_MAX = 4096;

/** The strong ETag of a payload: the first 24 hexadecimal digits of its SHA-256. */
export function etagFor(data: Uint8Array | string): string {
  return `"${createHash('sha256').update(data).digest('hex').slice(0, 24)}"`;
}

/** True when `If-None-Match` matches `etag` (RFC 9110 §13.1.2 weak comparison). */
export function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === '*') return true;
  const stripWeak = (tag: string) => (tag.startsWith('W/') ? tag.slice(2) : tag);
  const target = stripWeak(etag);
  for (const part of trimmed.split(',')) {
    if (stripWeak(part.trim()) === target) return true;
  }
  return false;
}

/**
 * The ETags of documents by what each is made of (the stored page's snapshot, the tile, the theme as it goes
 * in), so that a request whose inputs are unchanged is answered 304 without making the document again. A
 * restart loses all of it; it is made again when asked for.
 */
export class DocumentVersions {
  /** In the order of their last use. */
  readonly #versions = new Map<string, { etag: string; account: string }>();
  /** Requests whose version was known, and those whose document was made for it (for the tests). */
  readonly counts = { known: 0, made: 0 };

  /**
   * The ETag of `account`'s document made of `inputs`: remembered, or made now from `document()`. `inputs`
   * must name all that goes into the document; null where no such name is at hand, and then the document is
   * always made.
   */
  etag(account: string, inputs: string | null, document: () => Uint8Array): string {
    const known = inputs === null ? undefined : this.#versions.get(inputs);
    if (inputs !== null && known) {
      this.#versions.delete(inputs);
      this.#versions.set(inputs, known);
      this.counts.known++;
      return known.etag;
    }
    const etag = etagFor(document());
    this.counts.made++;
    if (inputs !== null) {
      this.#versions.set(inputs, { etag, account });
      if (this.#versions.size > VERSIONS_MAX) this.#versions.delete(this.#versions.keys().next().value as string);
    }
    return etag;
  }

  /** A deleted account's go. */
  forget(account: string): void {
    for (const [inputs, version] of this.#versions) if (version.account === account) this.#versions.delete(inputs);
  }
}
