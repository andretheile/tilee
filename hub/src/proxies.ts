// Which client address a request is counted under, for rate limits.
//
// Only a connection from one of TRUSTED_PROXIES has its headers believed. Workspaces call the hub
// directly, so a header they set themselves must never decide the address they are counted under;
// the connection's own address does. From a trusted proxy:
//   - CLIENT_ADDRESS_HEADER, when it is set (for Cloudflare, CF-Connecting-IP): the visitor's address
//     as the CDN saw it, when the header holds exactly one valid address. Behind Cloudflare and a
//     Traefik that replaces X-Forwarded-For with the edge it talked to, this is the only place the
//     visitor's own address survives.
//   - otherwise X-Forwarded-For, read from the right, past every trusted hop, to the first address
//     that is not one of them.
// resolveClientAddress is the one function that decides it, for every limit and every log line.
//
// A limit counts an address under addressKey: an IPv6 client under its /64 (the first four
// groups), because one client usually holds a whole /64 and could otherwise take a new address for
// every attempt; an IPv4 client, and an IPv4-mapped IPv6 address, under the IPv4 address itself.

import net from 'node:net';

/**
 * TRUSTED_PROXIES: comma-separated addresses, best the proxy's own (`192.168.240.250`, `::1`).
 * CIDR ranges (`192.168.240.0/24`) work too, but a range must never cover a workspace network,
 * or a workspace could choose its own address again. Throws on anything else, so a typo cannot
 * silently trust nobody, or everybody.
 */
export function parseTrustedProxies(value: string | undefined): string[] {
  const entries: string[] = [];
  for (const raw of (value ?? '').split(',')) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    const [address = '', prefix, extra] = entry.split('/');
    const family = net.isIP(address);
    const max = family === 4 ? 32 : 128;
    const validPrefix = prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= max);
    if (family === 0 || extra !== undefined || !validPrefix) {
      throw new Error(`TRUSTED_PROXIES entries are IP addresses, such as the proxy's own address 192.168.240.250, or CIDR ranges; got "${raw.trim()}"`);
    }
    entries.push(entry);
  }
  return entries;
}

/**
 * `::ffff:10.0.0.1` (or `::ffff:a00:1`) is how a dual-stack socket reports an IPv4 client; it is
 * 10.0.0.1. Anything else is trimmed and lower-cased, and otherwise kept as it was written.
 */
export function normalizeAddress(address: string): string {
  const trimmed = address.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(trimmed);
  if (mapped) return mapped[1]!;
  const groups = net.isIP(trimmed) === 6 ? ipv6Groups(trimmed) : null;
  if (groups && groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 255, groups[7]! >> 8, groups[7]! & 255].join('.');
  }
  return trimmed;
}

/** The eight 16-bit groups of a valid IPv6 address (`::` expanded, an IPv4 tail as two groups, a zone dropped). */
function ipv6Groups(address: string): number[] | null {
  const bare = address.split('%')[0] ?? '';
  const parts = (text: string): number[] | null => {
    if (text === '') return [];
    const out: number[] = [];
    for (const part of text.split(':')) {
      if (part.includes('.')) {
        const bytes = part.split('.').map(Number);
        if (bytes.length !== 4 || bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) return null;
        out.push((bytes[0]! << 8) | bytes[1]!, (bytes[2]! << 8) | bytes[3]!);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(parseInt(part, 16));
      }
    }
    return out;
  };
  const [head = '', tail, extra] = bare.split('::');
  if (extra !== undefined) return null;
  const front = parts(head);
  const back = tail === undefined ? [] : parts(tail);
  if (!front || !back) return null;
  const missing = 8 - front.length - back.length;
  if (missing < 0 || (tail === undefined && missing !== 0)) return null;
  return [...front, ...Array<number>(missing).fill(0), ...back];
}

/**
 * The key a limit counts an address under: an IPv6 address by its /64, as
 * `2001:db8:1:2::/64`; an IPv4 address, or an IPv4-mapped one, as the IPv4 address; anything else
 * (no address at all) as it is.
 */
export function addressKey(address: string): string {
  const normalized = normalizeAddress(address);
  if (net.isIP(normalized) !== 6) return normalized;
  const groups = ipv6Groups(normalized);
  return groups ? `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64` : normalized;
}

/**
 * The two networks around a key of addressKey, the narrow one first: an IPv6 /64 lies in its /48
 * (what one site or customer is usually given) and its /32 (what a provider usually holds); an IPv4
 * address in its /24 and its /16. Null for anything that is not an address (no address at all, a
 * handle, a hash). A table that refuses when full lets no such network take more than its share
 * (limiter.ts).
 */
export function addressNetworks(key: string): [string, string] | null {
  const bare = key.endsWith('/64') ? key.slice(0, -3) : key;
  if (net.isIP(bare) === 4) {
    const [a, b, c] = bare.split('.');
    return [`${a}.${b}.${c}.0/24`, `${a}.${b}.0.0/16`];
  }
  const groups = net.isIP(bare) === 6 ? ipv6Groups(bare) : null;
  if (!groups) return null;
  const prefix = (count: number) => groups.slice(0, count).map((g) => g.toString(16)).join(':');
  return [`${prefix(3)}::/48`, `${prefix(2)}::/32`];
}

/** HTTP field names (RFC 9110, "token"). */
const FIELD_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * CLIENT_ADDRESS_HEADER: the header in which the proxy in front passes the visitor's own address,
 * such as CF-Connecting-IP; null when it is not set. Refused at start when it is not a valid HTTP
 * field name, or when there is no trusted proxy it could be believed from.
 */
export function parseClientAddressHeader(value: string | undefined, trustedProxies: readonly string[]): string | null {
  if (value === undefined || value === '') return null;
  if (!FIELD_NAME.test(value)) {
    throw new Error(`CLIENT_ADDRESS_HEADER must be an HTTP header name such as CF-Connecting-IP (letters, digits and !#$%&'*+.^_\`|~-), got ${JSON.stringify(value)}`);
  }
  if (trustedProxies.length === 0) {
    throw new Error('CLIENT_ADDRESS_HEADER is believed only from TRUSTED_PROXIES; set TRUSTED_PROXIES to the address of the proxy that passes it on');
  }
  return value.toLowerCase();
}

/** The header's value as a client address: exactly one valid IP address, normalised; null otherwise. */
function singleAddress(value: string | undefined): string | null {
  if (value === undefined) return null;
  const address = normalizeAddress(value);
  return address.length <= 64 && net.isIP(address) !== 0 ? address : null;
}

const lists = new WeakMap<readonly string[], net.BlockList>();

function blockList(entries: readonly string[]): net.BlockList {
  let list = lists.get(entries);
  if (!list) {
    list = new net.BlockList();
    for (const entry of entries) {
      const [address = '', prefix] = entry.split('/');
      const type = net.isIP(address) === 6 ? 'ipv6' : 'ipv4';
      if (prefix === undefined) list.addAddress(address, type);
      else list.addSubnet(address, Number(prefix), type);
    }
    lists.set(entries, list);
  }
  return list;
}

/** True when `address` is one of the trusted proxies. */
export function isTrustedProxy(entries: readonly string[], address: string): boolean {
  if (entries.length === 0) return false;
  const normalized = normalizeAddress(address);
  const family = net.isIP(normalized);
  if (family === 0) return false;
  return blockList(entries).check(normalized, family === 6 ? 'ipv6' : 'ipv4');
}

/**
 * The address a request is counted under: the connection's own address, unless it comes from a
 * trusted proxy; then the address in the CDN's header (`clientHeader`, the value of
 * CLIENT_ADDRESS_HEADER) when that is exactly one valid address, and otherwise the right-most
 * X-Forwarded-For entry that is not itself a trusted proxy.
 */
export function resolveClientAddress(
  entries: readonly string[],
  socketAddress: string | undefined,
  forwardedFor: string | undefined,
  clientHeader?: string,
): string {
  const remote = socketAddress ? normalizeAddress(socketAddress) : 'unknown';
  if (!isTrustedProxy(entries, remote)) return remote;
  const fromHeader = singleAddress(clientHeader);
  if (fromHeader) return fromHeader;
  if (!forwardedFor) return remote;
  const hops = forwardedFor
    .split(',')
    .map((hop) => normalizeAddress(hop).slice(0, 64))
    .filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i] ?? '';
    if (i === 0 || !isTrustedProxy(entries, hop)) return hop;
  }
  return remote;
}
