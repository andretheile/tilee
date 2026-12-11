// Which addresses the hub may fetch from for someone else's sake (a gallery, only from public
// addresses; a tile's library, from the two code hosts only). The hub has no other code that
// fetches from an address a stranger chose or a path a stranger named; this is its guard, and its
// rules are those of the runner's proxy (runner/src/project-proxy.ts, closedRanges), read here byte
// by byte so that every way of writing an address means the same: never this machine, a private,
// shared, link-local, unique-local, multicast, reserved or documentation range, an unspecified
// address, nor any of them mapped into IPv6. A name is looked up once, every address it has must be
// public, and the connection goes to the address that was checked (gallery-fetch.ts), so that a
// second lookup cannot answer otherwise.
// The policy is passed into the fetcher in code. The hub's start-up wiring passes PUBLIC_ONLY; only a
// test builds another one, in its own code: no setting and no variable of the environment reaches it.

import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';

/** An IPv4 address as its four bytes, or null when it is not one written the usual way. */
function v4Bytes(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** An IPv6 address as its sixteen bytes (with `::` and a dotted IPv4 end), or null; a zone (`%eth0`) is none. */
function v6Bytes(text: string): number[] | null {
  if (text.includes('%') || !/^[0-9a-fA-F:.]+$/.test(text)) return null;
  let tail: number[] = [];
  let body = text;
  const lastColon = body.lastIndexOf(':');
  if (body.slice(lastColon + 1).includes('.')) {
    const v4 = v4Bytes(body.slice(lastColon + 1));
    if (!v4) return null;
    tail = v4;
    body = body.slice(0, lastColon + 1);
    if (!body.endsWith('::')) body = body.slice(0, -1);
  }
  // The dotted end stands for the last two groups.
  const wanted = tail.length ? 6 : 8;
  const halves = body.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const back = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups: string[];
  if (halves.length === 1) {
    if (head.length !== wanted) return null;
    groups = head;
  } else {
    if (head.length + back.length > wanted - 1) return null;
    groups = [...head, ...Array<string>(wanted - head.length - back.length).fill('0'), ...back];
  }
  const out: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
    const n = Number.parseInt(group, 16);
    out.push(n >> 8, n & 0xff);
  }
  out.push(...tail);
  return out.length === 16 ? out : null;
}

/** An address as its bytes: four for IPv4, sixteen for IPv6; null when it is no address. */
export function addressBytes(address: string): number[] | null {
  const text = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
  const family = net.isIP(text);
  if (family === 4) return v4Bytes(text);
  if (family === 6) return v6Bytes(text);
  return null;
}

const prefixOf = (bytes: readonly number[], bits: number): bigint => {
  let value = 0n;
  for (const b of bytes) value = (value << 8n) | BigInt(b);
  const total = BigInt(bytes.length * 8);
  return value >> (total - BigInt(bits));
};
const inRange = (bytes: readonly number[], base: readonly number[], bits: number): boolean => prefixOf(bytes, bits) === prefixOf(base, bits);

/** IPv4 ranges that are not public (RFC 6890 and its kin), as [address, prefix]. */
const CLOSED_V4: readonly [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
/**
 * IPv6: only global unicast (2000::/3) can be public, and of it not the protocol assignments
 * (2001::/23, Teredo among them), documentation (2001:db8::/32, 3fff::/20) and 6to4 (2002::/16),
 * which carries an IPv4 address of anyone's choosing. Everything outside 2000::/3 is closed:
 * unspecified, loopback, IPv4-compatible, NAT64, discard, unique-local, link-local, site-local,
 * multicast; an IPv4 address mapped into IPv6 (::ffff:0:0/96) is judged as the IPv4 address it holds.
 */
const CLOSED_V6: readonly [string, number][] = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]];

const parse = (address: string): number[] => addressBytes(address)!;
const CLOSED_V4_BYTES = CLOSED_V4.map(([a, bits]) => [parse(a), bits] as const);
const CLOSED_V6_BYTES = CLOSED_V6.map(([a, bits]) => [parse(a), bits] as const);
const GLOBAL_UNICAST = parse('2000::');

/** This machine's own addresses, each closed whatever its range (one of a public interface too). */
function ownAddresses(): Set<string> {
  const own = new Set<string>();
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const a of addresses ?? []) {
      const bytes = addressBytes(a.address);
      if (bytes) own.add(bytes.join('.'));
    }
  }
  return own;
}

function publicV4(bytes: readonly number[]): boolean {
  return !CLOSED_V4_BYTES.some(([base, bits]) => inRange(bytes, base, bits));
}

/**
 * Whether `address` (an IP literal, with or without brackets) is public, and not one of this
 * machine's (read at each call: an interface can come and go while the hub runs).
 */
export function isPublicAddress(address: string, own: ReadonlySet<string> = ownAddresses()): boolean {
  const bytes = addressBytes(address);
  if (!bytes) return false;
  if (own.has(bytes.join('.'))) return false;
  if (bytes.length === 4) return publicV4(bytes);
  // ::ffff:a.b.c.d, however it is written: the IPv4 address it holds.
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    const v4 = bytes.slice(12);
    return !own.has(v4.join('.')) && publicV4(v4);
  }
  if (!inRange(bytes, GLOBAL_UNICAST, 3)) return false;
  return !CLOSED_V6_BYTES.some(([base, bits]) => inRange(bytes, base, bits));
}

/** Which addresses a fetch may connect to. */
export interface AddressPolicy {
  allows(address: string): boolean;
}

/** The hub's own policy: public addresses only. */
export const PUBLIC_ONLY: AddressPolicy = Object.freeze({ allows: (address: string) => isPublicAddress(address) });

/** A name's addresses. */
export type Lookup = (host: string) => Promise<{ address: string; family: 4 | 6 }[]>;

/**
 * The hub's own lookup: the name server's A and AAAA answers (c-ares, with a time limit, never the
 * thread pool that the hub's file work shares). The machine's hosts file is not read.
 */
export function systemLookup(timeoutMs = 5_000): Lookup {
  const resolver = new dns.Resolver({ timeout: timeoutMs, tries: 1 });
  return async (host) => {
    const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
    const found = [
      ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 as const })) : []),
      ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 as const })) : []),
    ];
    if (found.length === 0) throw new Error('no address');
    return found;
  };
}

/** The address a fetch connects to: the host's own when it is an address, else its name's, once. */
type Resolved = { ok: true; address: string; family: 4 | 6 } | { ok: false; reason: 'not_public' | 'lookup' };

/**
 * Looks a host up once and checks it: an address as it is, a name by every address it has, each of
 * which must be allowed (a name that also points inside is refused whole). The connection then goes
 * to the address answered here, and to no other.
 */
export async function resolveChecked(host: string, policy: AddressPolicy, lookup: Lookup): Promise<Resolved> {
  const literal = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const family = net.isIP(literal);
  if (family !== 0) return policy.allows(literal) ? { ok: true, address: literal, family: family as 4 | 6 } : { ok: false, reason: 'not_public' };
  let found: { address: string; family: 4 | 6 }[];
  try {
    found = await lookup(literal);
  } catch {
    return { ok: false, reason: 'lookup' };
  }
  if (!Array.isArray(found) || found.length === 0) return { ok: false, reason: 'lookup' };
  if (!found.every((a) => typeof a?.address === 'string' && net.isIP(a.address) !== 0 && policy.allows(a.address))) return { ok: false, reason: 'not_public' };
  const first = found[0]!;
  return { ok: true, address: first.address, family: net.isIP(first.address) as 4 | 6 };
}
