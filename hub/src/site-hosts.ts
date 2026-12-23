// Host names of their own for public sites. The administrator gives
// one with `hub admin site-host <handle> <name> <host>`; the hub then answers requests for that host
// with that site and nothing else, under the same policy and only while the site is public.
//
// They are kept in `{DATA_DIR}/site-hosts.json`, which the admin CLI writes (whole, then renamed
// into place) and the running hub reads again when it changed, looking at most once a second. A
// file and not a table: the admin CLI works on the server beside a running hub, and a host is
// a setting of the server like its proxy's rule for it (docker/README.md).

import fs from 'node:fs';
import path from 'node:path';
import { isAccountId } from './account-ids.ts';
import { EMBED_HOST_PATTERN } from './shared/types.ts';
import { SITE_NAME_PATTERN } from '@tilee/rules/sites';
import { writeFileAtomic } from './files.ts';

const SITE_HOSTS_FILE = 'site-hosts.json';
/** More would be a hub of sites, which this is not. */
const SITE_HOSTS_MAX = 100;

export interface SiteHost {
  host: string;
  /** Whose site it is: the account's id. */
  user: string;
  site: string;
  since: string;
}

/** A host as a request names it, lower case: `name` or `name:port`; null for anything else. */
function siteHostName(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/\.$/, '');
  return EMBED_HOST_PATTERN.test(host) ? host : null;
}

/** What the file holds, checked entry by entry; an entry that is not one is left out. */
function readSiteHosts(dataDir: string): SiteHost[] {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dataDir, SITE_HOSTS_FILE), 'utf8'));
  } catch {
    return [];
  }
  const hosts = (raw as { hosts?: unknown } | null)?.hosts;
  if (!Array.isArray(hosts)) return [];
  const out: SiteHost[] = [];
  for (const entry of hosts.slice(0, SITE_HOSTS_MAX)) {
    const e = entry as Partial<SiteHost> | null;
    if (!e || typeof e.host !== 'string' || typeof e.site !== 'string') continue;
    const host = siteHostName(e.host);
    if (!host || !isAccountId(e.user) || !SITE_NAME_PATTERN.test(e.site)) continue;
    out.push({ host, user: e.user, site: e.site, since: typeof e.since === 'string' ? e.since : '' });
  }
  return out;
}

/** Writes the whole list, into a new file renamed over the old one. */
function writeSiteHosts(dataDir: string, hosts: readonly SiteHost[]): void {
  const file = path.join(dataDir, SITE_HOSTS_FILE);
  writeFileAtomic(file, `${JSON.stringify({ version: 1, hosts }, null, 2)}\n`, { mode: 0o644 });
}

/**
 * The host names of a deleted account's sites go with it. Returns how many
 * went. The file is written only when one did.
 */
export function removeSiteHostsOf(dataDir: string, user: string): number {
  const hosts = readSiteHosts(dataDir);
  const kept = hosts.filter((h) => h.user !== user);
  if (kept.length !== hosts.length) writeSiteHosts(dataDir, kept);
  return hosts.length - kept.length;
}

/** The running hub's view of the file. */
export class SiteHosts {
  readonly #dataDir: string;
  readonly #now: () => number;
  #checkedAt = Number.NEGATIVE_INFINITY;
  #stamp = '';
  #byHost = new Map<string, SiteHost>();

  constructor(dataDir: string, now: () => number = Date.now) {
    this.#dataDir = dataDir;
    this.#now = now;
  }

  /** The site a host is given to, or null. */
  lookup(host: string): SiteHost | null {
    this.#refresh();
    return this.#byHost.get(host.toLowerCase()) ?? null;
  }

  /** Whether a host is given by the name `name` (lower case, no dot at its end), on any port. */
  named(name: string): boolean {
    this.#refresh();
    for (const host of this.#byHost.keys()) if (host.replace(/:\d+$/, '') === name) return true;
    return false;
  }

  /** Whether any host is given at all: without one, nothing of this runs for a request. */
  any(): boolean {
    this.#refresh();
    return this.#byHost.size > 0;
  }

  #refresh(): void {
    const now = this.#now();
    if (now - this.#checkedAt < 1000) return;
    this.#checkedAt = now;
    let stamp = '';
    try {
      const stat = fs.statSync(path.join(this.#dataDir, SITE_HOSTS_FILE));
      stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    } catch {
      stamp = 'none';
    }
    if (stamp === this.#stamp) return;
    this.#stamp = stamp;
    this.#byHost = new Map(readSiteHosts(this.#dataDir).map((entry) => [entry.host, entry]));
  }
}

/**
 * `hub admin site-host`: without arguments, every host and the site it is given to; `<handle>
 * <name> <host>` gives that host to a site (replacing what the host had); `--remove <host>` takes
 * it back. Exit codes as the admin CLI's: 0 done, 1 refused, 2 usage.
 */
export function siteHostCommand(
  rest: readonly string[],
  context: { dataDir: string; widgetOrigin: string; publicOrigin: string; idOf: (handle: string) => string | null; handleOf: (user: string) => string },
  io: { out(line: string): void; err(line: string): void },
  now: () => number = Date.now,
): number {
  const hosts = readSiteHosts(context.dataDir);
  if (rest.length === 0) {
    if (hosts.length === 0) io.err('No site has a host name of its own.');
    for (const h of hosts) io.out(`${h.host}  ${context.handleOf(h.user)}/${h.site}  since ${h.since.replace('T', ' ').replace(/\.\d+Z$/, 'Z') || 'unknown'}`);
    return 0;
  }
  if (rest[0] === '--remove') {
    const host = rest.length === 2 ? siteHostName(rest[1] ?? '') : null;
    if (!host) {
      io.err('site-host --remove needs exactly one host name, such as notes.example.org');
      return 2;
    }
    const kept = hosts.filter((h) => h.host !== host);
    if (kept.length === hosts.length) {
      io.err(`${host} is not given to any site; nothing to remove.`);
      return 0;
    }
    writeSiteHosts(context.dataDir, kept);
    io.err(`${host} no longer answers with a site. Take its rule out of the proxy too (docker/README.md, "A site at a host name of its own").`);
    return 0;
  }
  if (rest.length !== 3) {
    io.err('site-host takes no arguments (a list), <handle> <name> <host>, or --remove <host>');
    return 2;
  }
  const [rawHandle = '', name = '', rawHost = ''] = rest;
  const handle = rawHandle.trim().toLowerCase().replace(/^@/, '');
  const host = siteHostName(rawHost);
  const user = context.idOf(handle);
  if (user === null) {
    io.err(`there is no account "${handle.slice(0, 40)}"`);
    return 1;
  }
  if (!SITE_NAME_PATTERN.test(name)) {
    io.err(`"${name.slice(0, 40)}" is not a site name: lowercase letters, digits and hyphens, at most 40 characters (the folder sites/<name>/)`);
    return 1;
  }
  if (!host) {
    io.err(`"${rawHost.slice(0, 80)}" is not a host name such as notes.example.org or example.org:8443`);
    return 1;
  }
  const own = [context.widgetOrigin, context.publicOrigin].map((origin) => new URL(origin).host.toLowerCase());
  if (own.includes(host)) {
    io.err(`${host} is the hub's own address; a site gets a host name of its own`);
    return 1;
  }
  const others = hosts.filter((h) => h.host !== host);
  if (others.length >= SITE_HOSTS_MAX) {
    io.err(`at most ${SITE_HOSTS_MAX} host names are given to sites`);
    return 1;
  }
  const replaced = hosts.find((h) => h.host === host);
  writeSiteHosts(context.dataDir, [...others, { host, user, site: name, since: new Date(now()).toISOString() }].sort((a, b) => (a.host < b.host ? -1 : 1)));
  io.err(
    `${host} now answers with the site ${handle}/${name}${replaced ? ` (it showed ${context.handleOf(replaced.user)}/${replaced.site} before)` : ''}, while that site is public: ` +
      `a tile of it on the page of ${handle}, and the page on. The proxy needs a rule for the host too (docker/README.md, "A site at a host name of its own").`,
  );
  return 0;
}
