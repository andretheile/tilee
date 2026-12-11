// Compression of answers (zstd, Brotli, gzip) and their ETags, with Node's own
// `node:zlib` and `node:crypto`.
//
// The hub compresses two kinds of answer and no other: a file of the page's build other than its
// HTML (static.ts), and a widget document (widget-server.ts). Never: an answer under /api/, the
// page's HTML, an event stream, a picture, a site's file, a refusal.
//
// Compressing takes time that grows with the body, which for a widget document is the account's
// choice (up to 1 MB). So the main loop compresses a body only up to LOOP_COMPRESS_MAX_BYTES; a
// larger widget document is compressed in a worker, at most once at a time per version and
// encoding, and sent as it is until that is done. What was compressed is kept in CompressedBodies,
// bounded in bytes and per account, and dropped when its address serves another version.

import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';

export type ContentEncoding = 'zstd' | 'br' | 'gzip';

const HAS_ZSTD = typeof (zlib as unknown as { zstdCompressSync?: unknown }).zstdCompressSync === 'function';

/** Server preference order among equal-priority encodings accepted by the client. */
export const SUPPORTED_ENCODINGS: readonly ContentEncoding[] = HAS_ZSTD ? ['zstd', 'br', 'gzip'] : ['br', 'gzip'];

const COMPRESSIBLE_EXTENSIONS = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.json', '.map', '.svg', '.txt', '.webmanifest']);
const SIDECAR_EXTENSIONS = new Set(['.br', '.gz', '.zst']);

/** Below this a body is sent as it is: framing would eat what compression saves. */
const DEFAULT_COMPRESS_MIN_BYTES = 512;
/** The largest body the main loop compresses itself (about 1 ms of zstd or Brotli, a few of gzip). */
export const LOOP_COMPRESS_MAX_BYTES = 64 * 1024;
/** What CompressedBodies keeps at most, in bytes of compressed bodies. */
const COMPRESSED_BODIES_MAX_BYTES = 32 * 1024 * 1024;
/** The addresses CompressedBodies remembers the version of. */
const COMPRESSED_BODIES_MAX_ADDRESSES = 4096;

export function isCompressibleExt(ext: string): boolean {
  return COMPRESSIBLE_EXTENSIONS.has(ext.toLowerCase());
}

/** True for a pre-compressed file of the build (`.br`, `.gz`, `.zst`), which is never served by its own address. */
export function isPrecompressedSidecar(file: string): boolean {
  const dot = file.lastIndexOf('.');
  if (dot < 0) return false;
  return SIDECAR_EXTENSIONS.has(file.slice(dot).toLowerCase());
}

export function sidecarSuffix(encoding: ContentEncoding): '.zst' | '.br' | '.gz' {
  if (encoding === 'zstd') return '.zst';
  if (encoding === 'br') return '.br';
  return '.gz';
}

/**
 * Parses an HTTP `Accept-Encoding` header (RFC 9110 §12.5.3) and picks the best supported
 * encoding, honouring `q` weights (`q=0` explicitly forbids an encoding) and breaking ties by
 * server preference (`zstd` > `br` > `gzip`).
 */
export function negotiateEncoding(
  acceptEncoding: string | undefined,
  available: readonly ContentEncoding[] = SUPPORTED_ENCODINGS,
): ContentEncoding | null {
  if (!acceptEncoding || available.length === 0) return null;
  const qByName = new Map<string, number>();
  let wildcardQ: number | null = null;

  for (const part of acceptEncoding.split(',')) {
    const tokens = part.trim().split(';');
    const name = tokens[0]?.trim().toLowerCase();
    if (!name) continue;
    let q = 1;
    for (let i = 1; i < tokens.length; i++) {
      const param = tokens[i]!.trim();
      const m = /^q\s*=\s*([0-9]+(?:\.[0-9]+)?)$/i.exec(param);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed)) q = Math.max(0, Math.min(1, parsed));
      }
    }
    if (name === '*') {
      wildcardQ = q;
    } else if (name === 'x-gzip') {
      qByName.set('gzip', q);
    } else {
      qByName.set(name, q);
    }
  }

  let best: ContentEncoding | null = null;
  let bestQ = 0;
  for (const enc of available) {
    const q = qByName.has(enc) ? qByName.get(enc)! : wildcardQ ?? 0;
    if (q > bestQ) {
      bestQ = q;
      best = enc;
    }
  }
  return best;
}

/** Compresses `data` with `encoding` at the fast levels of each: zstd 3, Brotli 4, gzip 6. */
export function compressBytes(data: Uint8Array, encoding: ContentEncoding): Uint8Array {
  if (encoding === 'zstd') {
    const fn = (zlib as unknown as { zstdCompressSync: (buf: Uint8Array, opts?: { params?: Record<number, number> }) => Buffer }).zstdCompressSync;
    const zstdParams = (zlib.constants as unknown as { ZSTD_c_compressionLevel?: number }).ZSTD_c_compressionLevel;
    return fn(data, zstdParams !== undefined ? { params: { [zstdParams]: 3 } } : undefined);
  }
  if (encoding === 'br') {
    return zlib.brotliCompressSync(data, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.byteLength,
      },
    });
  }
  return zlib.gzipSync(data, { level: 6 });
}

/**
 * Compresses `data` on the main loop if the client accepts a supported encoding, the body is at least
 * `minBytes` and at most LOOP_COMPRESS_MAX_BYTES, and the result is smaller. A larger body is sent as
 * it is.
 */
export function compressPayload(
  data: Uint8Array,
  acceptEncoding: string | undefined,
  options: { minBytes?: number; available?: readonly ContentEncoding[] } = {},
): { body: Uint8Array; encoding: ContentEncoding | null } {
  const minBytes = options.minBytes ?? DEFAULT_COMPRESS_MIN_BYTES;
  if (data.byteLength < minBytes || data.byteLength > LOOP_COMPRESS_MAX_BYTES) return { body: data, encoding: null };
  const encoding = negotiateEncoding(acceptEncoding, options.available ?? SUPPORTED_ENCODINGS);
  if (!encoding) return { body: data, encoding: null };
  const compressed = compressBytes(data, encoding);
  if (compressed.byteLength >= data.byteLength) return { body: data, encoding: null };
  return { body: compressed, encoding };
}

/** The first 24 hexadecimal digits of the SHA-256 of `data`: a version's name in its ETag. */
function digestOf(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 24);
}

/** A strong ETag (RFC 9110) for a payload, scoped by its Content-Encoding when compressed. */
export function etagFor(data: Uint8Array | string, encoding: ContentEncoding | null = null): string {
  return etagOf(digestOf(data), encoding);
}

export function etagOf(digest: string, encoding: ContentEncoding | null): string {
  return encoding ? `"${digest}-${encoding}"` : `"${digest}"`;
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
 * The ETag of `If-None-Match` that names this version (`digest`) in any of its encodings, or null:
 * a browser that holds any of them holds this version, and is answered 304 before anything is
 * compressed.
 */
export function heldVersion(header: string | undefined, digest: string): string | null {
  if (!header) return null;
  for (const encoding of [null, ...SUPPORTED_ENCODINGS] as const) {
    const etag = etagOf(digest, encoding);
    if (matchesIfNoneMatch(header, etag)) return etag;
  }
  return null;
}

/** What CompressedBodies has done since the start (for tests and measurements of the main loop). */
interface CompressedBodiesStats {
  /** Bodies compressed on the main loop, and the largest of them in bytes. */
  onLoop: number;
  largestOnLoop: number;
  /** Bodies handed to a worker, those that came back, and those the workers could not take. */
  toWorker: number;
  fromWorker: number;
  notTaken: number;
  /** Bodies not handed to a worker because two of the same account's were on their way already. */
  overShare: number;
  /** Answers sent from what was kept. */
  hits: number;
  /** Requests whose version was known from what the document is made of, without rendering or hashing it; and those whose document was rendered and hashed for it. */
  versionsKnown: number;
  versionsMade: number;
  /** What is kept now. */
  entries: number;
  bytes: number;
  addresses: number;
  versions: number;
}

interface CompressedBodiesOptions {
  /** Compresses beside the main loop (a worker thread of the hub); rejects when the workers are busy. */
  compressBeside: (data: Uint8Array, encoding: ContentEncoding) => Promise<Uint8Array>;
  maxBytes?: number;
  /** What one account's bodies may take of maxBytes (an eighth). */
  accountBytes?: number;
  /** How many of one account's bodies may be on their way to a worker at once (2). */
  accountPending?: number;
  maxAddresses?: number;
  /** How many versions are remembered by what their documents are made of (4,096). */
  maxVersions?: number;
  loopMaxBytes?: number;
}

/** A body, or the note that compressing did not make it smaller, and the account it is counted for. */
interface Kept {
  body: Uint8Array | null;
  account: string;
}

/**
 * The compressed bodies of widget documents, per version and encoding (a named place of the hub's
 * memory). A version is the SHA-256 of the document as
 * sent; an address is where it was asked for; an account is the one whose document it is (its owner,
 * or for a preview of the library the one looking).
 *
 * - At most one compression at a time per version and encoding: on the main loop up to
 *   LOOP_COMPRESS_MAX_BYTES, beside it above that (meanwhile the document goes out as it is), and at
 *   most two of an account's beside it at once. A body evicted or refused is compressed again when
 *   it is asked for.
 * - The bodies are bounded in bytes, and one account's to an eighth of that: what goes first is the
 *   account's own least recently used; when the whole store is full, the least recently used of the
 *   account that holds most. A version's bodies go as soon as no address remembered here serves it.
 * - The version of what a document is made of (the stored page's snapshot, the widget, the theme as
 *   it goes into the document) is remembered, so that a request whose inputs are unchanged is
 *   answered 304, or from a kept body, without rendering or hashing the document.
 *
 * A restart loses all of it; it is made again when asked for.
 */
export class CompressedBodies {
  /** `<digest>:<encoding>` to what is kept, in the order of their last use. */
  readonly #bodies = new Map<string, Kept>();
  /** Per account, its keys and their sizes in the order of their last use, and its bytes. */
  readonly #accounts = new Map<string, { keys: Map<string, number>; bytes: number }>();
  /** Address to the digest it last served, in the order of their last use. */
  readonly #addresses = new Map<string, string>();
  /** Digest to how many remembered addresses serve it. */
  readonly #served = new Map<string, number>();
  /** What a document is made of to its version's digest, in the order of their last use. */
  readonly #versions = new Map<string, string>();
  /** Compressions on their way beside the loop, and how many of each account's. */
  readonly #pending = new Set<string>();
  readonly #pendingBy = new Map<string, number>();
  readonly #options: Required<CompressedBodiesOptions>;
  #bytes = 0;
  readonly #stats = { onLoop: 0, largestOnLoop: 0, toWorker: 0, fromWorker: 0, notTaken: 0, overShare: 0, hits: 0, versionsKnown: 0, versionsMade: 0 };

  constructor(options: CompressedBodiesOptions) {
    const maxBytes = options.maxBytes ?? COMPRESSED_BODIES_MAX_BYTES;
    this.#options = {
      maxBytes,
      accountBytes: Math.floor(maxBytes / 8),
      accountPending: 2,
      maxAddresses: COMPRESSED_BODIES_MAX_ADDRESSES,
      maxVersions: COMPRESSED_BODIES_MAX_ADDRESSES,
      loopMaxBytes: LOOP_COMPRESS_MAX_BYTES,
      ...options,
    };
  }

  /**
   * The version (digest) of the document made of `inputs`: remembered when it was made before, or
   * made now from `document()` and remembered. `inputs` must name all that goes into the document
   * (the stored page by its snapshot's digest, the widget's name, the theme as it goes in); null
   * where no such name is at hand, and then the document is always hashed.
   */
  version(inputs: string | null, document: () => Uint8Array): string {
    const known = inputs === null ? undefined : this.#versions.get(inputs);
    if (inputs !== null && known !== undefined) {
      this.#versions.delete(inputs);
      this.#versions.set(inputs, known);
      this.#stats.versionsKnown++;
      return known;
    }
    const digest = digestOf(document());
    this.#stats.versionsMade++;
    if (inputs !== null) {
      this.#versions.set(inputs, digest);
      while (this.#versions.size > this.#options.maxVersions) this.#versions.delete(this.#versions.keys().next().value as string);
    }
    return digest;
  }

  /** Notes that `address` serves the version `digest` now; the version it served before goes when nothing else serves it. */
  serves(address: string, digest: string): void {
    const before = this.#addresses.get(address);
    this.#addresses.delete(address);
    this.#addresses.set(address, digest);
    if (before === digest) return;
    this.#served.set(digest, (this.#served.get(digest) ?? 0) + 1);
    if (before !== undefined) this.#release(before);
    while (this.#addresses.size > this.#options.maxAddresses) {
      const [oldest, served] = this.#addresses.entries().next().value as [string, string];
      this.#addresses.delete(oldest);
      this.#release(served);
    }
  }

  /**
   * The body to send for the document (version `digest`, the account's, at `address`), in `encoding`
   * when the client takes one: kept, or compressed now when it is small, or as it is while a worker
   * compresses it for the next request. `data` is the document's bytes, or how to make them: they are
   * made only when no kept body answers.
   */
  body(
    account: string,
    address: string,
    digest: string,
    data: Uint8Array | (() => Uint8Array),
    encoding: ContentEncoding | null,
  ): { body: Uint8Array; encoding: ContentEncoding | null } {
    this.serves(address, digest);
    let bytes: Uint8Array | null = typeof data === 'function' ? null : data;
    const document = (): Uint8Array => (bytes ??= (data as () => Uint8Array)());
    const key = encoding ? `${digest}:${encoding}` : null;
    const kept = key ? this.#bodies.get(key) : undefined;
    if (key && kept) {
      this.#touch(key, kept.account);
      this.#stats.hits++;
      return kept.body ? { body: kept.body, encoding } : { body: document(), encoding: null };
    }
    const doc = document();
    if (!encoding || !key || doc.byteLength < DEFAULT_COMPRESS_MIN_BYTES) return { body: doc, encoding: null };
    if (doc.byteLength <= this.#options.loopMaxBytes) {
      const compressed = compressBytes(doc, encoding);
      this.#stats.onLoop++;
      this.#stats.largestOnLoop = Math.max(this.#stats.largestOnLoop, doc.byteLength);
      const smaller = compressed.byteLength < doc.byteLength ? compressed : null;
      this.#keep(key, smaller, account);
      return smaller ? { body: smaller, encoding } : { body: doc, encoding: null };
    }
    if (!this.#pending.has(key)) {
      const theirs = this.#pendingBy.get(account) ?? 0;
      if (theirs >= this.#options.accountPending) {
        // Two of this account's are on their way: others' large documents get their turn.
        this.#stats.overShare++;
        return { body: doc, encoding: null };
      }
      this.#pending.add(key);
      this.#pendingBy.set(account, theirs + 1);
      this.#stats.toWorker++;
      const size = doc.byteLength;
      // A copy, which moves to the worker: the document's own bytes are being sent.
      this.#options
        .compressBeside(new Uint8Array(doc), encoding)
        .then((compressed) => {
          this.#stats.fromWorker++;
          // Kept only while an address still serves this version.
          if (this.#served.has(digest)) this.#keep(key, compressed.byteLength < size ? compressed : null, account);
        })
        .catch(() => {
          // The workers were busy, or the hub closes: sent as it is, and tried again at the next request.
          this.#stats.notTaken++;
        })
        .finally(() => {
          this.#pending.delete(key);
          const left = (this.#pendingBy.get(account) ?? 1) - 1;
          if (left > 0) this.#pendingBy.set(account, left);
          else this.#pendingBy.delete(account);
        });
    }
    return { body: doc, encoding: null };
  }

  /**
   * A deleted account's compressed documents go, with the addresses that
   * served them and the versions they were made as.
   */
  forget(account: string): void {
    const digests = new Set<string>();
    for (const key of [...(this.#accounts.get(account)?.keys.keys() ?? [])]) {
      digests.add(key.slice(0, key.lastIndexOf(':')));
      this.#drop(key);
    }
    this.#accounts.delete(account);
    this.#pendingBy.delete(account);
    for (const [address, digest] of [...this.#addresses]) {
      if (!digests.has(digest) && !address.startsWith(`/w/${account}/`)) continue;
      this.#addresses.delete(address);
      const left = (this.#served.get(digest) ?? 1) - 1;
      if (left > 0 && !digests.has(digest)) this.#served.set(digest, left);
      else this.#served.delete(digest);
    }
    for (const [inputs, digest] of [...this.#versions]) if (digests.has(digest)) this.#versions.delete(inputs);
  }

  /** The bytes of `account`'s bodies kept now. */
  accountBytes(account: string): number {
    return this.#accounts.get(account)?.bytes ?? 0;
  }

  stats(): CompressedBodiesStats {
    return { ...this.#stats, entries: this.#bodies.size, bytes: this.#bytes, addresses: this.#addresses.size, versions: this.#versions.size };
  }

  #touch(key: string, account: string): void {
    const kept = this.#bodies.get(key)!;
    this.#bodies.delete(key);
    this.#bodies.set(key, kept);
    const mine = this.#accounts.get(account);
    const size = mine?.keys.get(key);
    if (mine && size !== undefined) {
      mine.keys.delete(key);
      mine.keys.set(key, size);
    }
  }

  #keep(key: string, body: Uint8Array | null, account: string): void {
    const size = body?.byteLength ?? 0;
    if (size > this.#options.accountBytes) return;
    this.#drop(key);
    // The account's own least recently used first, so that its documents push out only its own.
    const mine = this.#accounts.get(account);
    while (mine && mine.keys.size > 0 && mine.bytes + size > this.#options.accountBytes) this.#drop(mine.keys.keys().next().value as string);
    this.#bodies.set(key, { body, account });
    const now = this.#accounts.get(account) ?? { keys: new Map<string, number>(), bytes: 0 };
    now.keys.set(key, size);
    now.bytes += size;
    this.#accounts.set(account, now);
    this.#bytes += size;
    // The whole store full (many accounts at once): the oldest of the account that holds most.
    while (this.#bytes > this.#options.maxBytes) {
      let most: { keys: Map<string, number>; bytes: number } | null = null;
      for (const held of this.#accounts.values()) if (!most || held.bytes > most.bytes) most = held;
      if (!most || most.keys.size === 0) break;
      this.#drop(most.keys.keys().next().value as string);
    }
  }

  #drop(key: string): void {
    const kept = this.#bodies.get(key);
    if (!kept) return;
    const size = kept.body?.byteLength ?? 0;
    this.#bytes -= size;
    this.#bodies.delete(key);
    const mine = this.#accounts.get(kept.account);
    if (mine) {
      mine.keys.delete(key);
      mine.bytes -= size;
      if (mine.keys.size === 0) this.#accounts.delete(kept.account);
    }
  }

  #release(digest: string): void {
    const left = (this.#served.get(digest) ?? 1) - 1;
    if (left > 0) {
      this.#served.set(digest, left);
      return;
    }
    this.#served.delete(digest);
    for (const encoding of SUPPORTED_ENCODINGS) this.#drop(`${digest}:${encoding}`);
  }
}
