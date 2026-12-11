// What binds an archive to a server, and the hold that keeps a workspace from
// being started, stopped, recreated, updated or removed while its archive is written or read.
//
// The server's id: 128 random bits, drawn the first time an archive is written or read on this
// server and kept in DATA_DIR/server-id. It is no secret and says nothing else of the server; it only
// names the server an archive says it comes from. What proves that this server wrote an archive is
// its MAC (archiveMac), whose key is drawn from the hub's own secret (DATA_DIR/secret) for this purpose
// alone and never leaves the server.
//
// A hold: DATA_DIR/holds/<handle>.json, written by the admin CLI (`hub admin hold`) with an owner (a
// random word the script that holds keeps) and a short time, which that script renews while it works
// and removes when it ends, however it ends; a hold that nobody renews ends by itself. While a
// workspace is held, the running hub neither starts nor stops it and gives the
// provisioner no job for it; the scripts that start, recreate, update or remove a workspace ask and
// refuse (`hub admin hold <handle> --check`), unless they are run by the holder itself. The hub reads
// the file at the moment it would act; nothing is kept in memory, so a hold also holds across a restart.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadOrCreateSecret } from './secrets.ts';

export const SERVER_ID_PATTERN = /^[0-9a-f]{32}$/;
/** The longest a hold lasts without being renewed. */
export const HOLD_MAX_MS = 60 * 60_000;
const HANDLE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const OWNER = /^[A-Za-z0-9_-]{16,64}$/;

/** This server's id, drawn once and kept in the hub's data folder. */
export function serverId(dataDir: string): string {
  const file = path.join(dataDir, 'server-id');
  try {
    const kept = fs.readFileSync(file, 'utf8').trim();
    if (SERVER_ID_PATTERN.test(kept)) return kept;
    throw new Error(`${file} does not hold a server id (32 hexadecimal characters); remove it to draw a new one`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const id = randomBytes(16).toString('hex');
  try {
    fs.writeFileSync(file, `${id}\n`, { flag: 'wx', mode: 0o644 });
    return id;
  } catch (error) {
    // Another process drew it at the same moment: theirs counts.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return serverId(dataDir);
    throw error;
  }
}

/** The algorithm of an archive's MAC, as the archive names it. */
export const ARCHIVE_MAC_ALGORITHM = 'HMAC-SHA256';
/** Where its key comes from, as the archive names it: the hub's secret, for this purpose alone. */
export const ARCHIVE_MAC_KEY = 'hub-secret/workspace-archives-v1';

function archiveKey(dataDir: string): Buffer {
  return createHmac('sha256', loadOrCreateSecret(dataDir)).update('workspace archives v1').digest();
}

/** This server's MAC of an archive's manifest, exactly as its bytes are in the archive. */
export function archiveMac(dataDir: string, manifest: Buffer): string {
  return createHmac('sha256', archiveKey(dataDir)).update(manifest).digest('hex');
}

/** Whether `mac` is this server's MAC of `manifest`; false for anything else, in constant time. */
export function archiveMacValid(dataDir: string, manifest: Buffer, mac: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(mac)) return false;
  return timingSafeEqual(Buffer.from(archiveMac(dataDir, manifest), 'hex'), Buffer.from(mac, 'hex'));
}

function holdFile(dataDir: string, handle: string): string {
  if (!HANDLE.test(handle)) throw new Error(`"${handle}" is not a handle`);
  return path.join(dataDir, 'holds', `${handle}.json`);
}

interface Hold {
  since: string;
  until: string;
  why: string;
  owner: string;
}

/** The hold on the workspace of `handle` that is in force now, or null. Never throws. */
export function heldNow(dataDir: string, handle: string, now = Date.now()): Hold | null {
  try {
    const hold = JSON.parse(fs.readFileSync(holdFile(dataDir, handle), 'utf8')) as Partial<Hold>;
    const until = typeof hold.until === 'string' ? Date.parse(hold.until) : NaN;
    if (!Number.isFinite(until) || until <= now || until > now + HOLD_MAX_MS + 60_000) return null;
    return { since: String(hold.since ?? ''), until: hold.until!, why: String(hold.why ?? ''), owner: String(hold.owner ?? '') };
  } catch {
    return null;
  }
}

/** A sentence for whoever is refused because of a hold. */
export function holdReason(hold: Hold): string {
  return `it is held while its archive is ${hold.why === 'import' ? 'read (scripts/import-workspace)' : 'written (scripts/export-workspace)'}, until ${hold.until} unless that ends sooner`;
}

/**
 * Runs `fn` while this process alone may look at and change the hold of `handle`, so that two
 * that ask in the same moment are never both told yes. The lock is a file
 * made exclusively; one left by a process that died is taken over after 10 seconds.
 */
function exclusively<T>(dataDir: string, handle: string, fn: () => T): T {
  const lock = `${holdFile(dataDir, handle)}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let tries = 0; ; tries++) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx', 0o600));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 10_000) fs.unlinkSync(lock);
      } catch {
        // gone meanwhile
      }
      if (tries > 1000) throw new Error(`the hold of "${handle}" is being changed by another process; try again`);
      Atomics.wait(wait, 0, 0, 5);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/**
 * Holds the workspace of `handle` for `ms` (at most HOLD_MAX_MS), for `owner`; renews a hold of the
 * same owner. Refused while another owner holds it: of two that ask at once, one is told yes. With
 * `renew`, only a hold that `owner` has now is renewed: one that was released by hand or
 * has ended is not taken again by its old holder's renewer.
 */
export function holdWorkspace(
  dataDir: string,
  handle: string,
  why: string,
  ms: number,
  owner: string,
  now = Date.now(),
  opts: { renew?: boolean } = {},
): { ok: true; hold: Hold } | { ok: false; hold: Hold | null } {
  if (!OWNER.test(owner)) throw new Error('the owner of a hold is 16 to 64 letters, digits, - and _');
  const file = holdFile(dataDir, handle);
  return exclusively(dataDir, handle, () => {
    const current = heldNow(dataDir, handle, now);
    if (current && current.owner !== owner) return { ok: false as const, hold: current };
    if (opts.renew && !current) return { ok: false as const, hold: null };
    const hold: Hold = {
      since: current?.since ?? new Date(now).toISOString(),
      until: new Date(now + Math.max(0, Math.min(ms, HOLD_MAX_MS))).toISOString(),
      why: why.slice(0, 20),
      owner,
    };
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(hold)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
    return { ok: true as const, hold };
  });
}

/** Ends a hold of `owner` (or any, without one); whether there was one to end. */
export function releaseWorkspace(dataDir: string, handle: string, owner: string | null): boolean {
  return exclusively(dataDir, handle, () => {
    const current = heldNow(dataDir, handle);
    if (current && owner !== null && current.owner !== owner) return false;
    try {
      fs.unlinkSync(holdFile(dataDir, handle));
      return current !== null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  });
}
