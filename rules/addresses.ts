// Full addresses: how a person and a tile are named across servers. On its own server a person is
// `anna` and a tile somebody else shares `@anna/budget`; any server may know them as `anna@tilee.example`
// and `@anna@tilee.example/budget`. An address that names the server it is read on is the short one: every
// reader here is told its own server's name and gives `server: null` for it, so that one person or
// tile never has two names in what is stored.
//
// An address says where somebody is found today; who they are is their account's number
// (`isAccountNumber`), which stays when the handle changes and is given to nobody else. What one server
// grants to a person of another is kept by the server's name and that number, never by the handle.
//
// A server's name is the host of its public address as a URL has it: lower case, umlauts in their
// `xn--` form, with `:port` unless it is 443. docs/test-vectors/addresses.json holds the cases that every
// program reading an address is held to, this file by hub/test/full-addresses.test.ts. Nothing here is
// an e-mail address, though one looks alike.

import { WIDGET_NAME_PATTERN } from './board-rules.ts';

/** A handle: the part before the server, and the owner in WIDGET_REF_PATTERN. */
export const HANDLE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** What a host is typed with: nothing that a URL would read as something else than a part of its name. */
const HOST_TYPED = /^[^\s/\\?#@%:[\]]+$/;
/** A host's name once it is in ASCII: labels of 1 to 63 characters. */
const HOST = /^[a-z0-9_-]{1,63}(?:\.[a-z0-9_-]{1,63})*$/;
const IPV6 = /^\[[0-9a-f:.]+\]$/;
const PORT = /^[1-9][0-9]{0,4}$/;
const HTTPS_PORT = 443;
/** The longest name of a host. */
const HOST_MAX = 253;
/** The longest address of a person: a handle, `@`, a host and a port. */
export const PERSON_ADDRESS_MAX = 40 + 1 + HOST_MAX + ':65535'.length;
/** The longest address of a tile: an `@`, a person's address, `/` and a widget's name. */
export const TILE_ADDRESS_MAX = 1 + PERSON_ADDRESS_MAX + 1 + 40;

/** A person: their handle, and the server they are on (`null`: this one). */
export interface PersonAddress {
  handle: string;
  server: string | null;
}

/** A tile: whose it is, its widget's name, and the server it is on (`null`: this one). */
export interface TileAddress {
  owner: string;
  server: string | null;
  widget: string;
}

/**
 * An account's lasting number: 15 decimal digits, the first not 0. It is a text everywhere, also in
 * JSON. It is drawn at random, so it tells nothing of when somebody came or how many there are; it is
 * no secret either, and knowing one is no right to anything.
 */
export const ACCOUNT_NUMBER_PATTERN = /^[1-9][0-9]{14}$/;

export function isAccountNumber(value: unknown): value is string {
  return typeof value === 'string' && ACCOUNT_NUMBER_PATTERN.test(value);
}

/** The name of the server whose public address is `origin` (PUBLIC_ORIGIN, such as `https://tilee.example`). */
export function serverNameOf(origin: string): string {
  const url = new URL(origin);
  // A URL leaves its scheme's own port out; 443 is the one that a server's name leaves out.
  const port = url.port || (url.protocol === 'http:' ? '80' : '');
  return port === '' || port === String(HTTPS_PORT) ? url.hostname : `${url.hostname}:${port}`;
}

/** A server's name as it was typed or sent, in the one form it is compared and kept in; null when it is none. */
export function parseServerName(raw: string): string | null {
  const text = raw.toLowerCase();
  const colon = /^(.*):([^:\]]*)$/s.exec(text);
  const host = colon ? colon[1]! : text;
  if (colon && !(PORT.test(colon[2]!) && Number(colon[2]) <= 65_535)) return null;
  const port = colon && Number(colon[2]) !== HTTPS_PORT ? `:${colon[2]}` : '';
  const typed = host.normalize('NFC');
  if (!HOST_TYPED.test(typed) && !IPV6.test(typed)) return null;
  let hostname: string;
  try {
    hostname = new URL(`https://${typed}`).hostname;
  } catch {
    return null;
  }
  if (hostname.length > HOST_MAX || !(HOST.test(hostname) || IPV6.test(hostname))) return null;
  // `1.1` is the address 1.0.0.1 for a URL: only a host that is written as it is meant names a server.
  if (/^[\x21-\x7e]+$/.test(typed) && hostname !== typed) return null;
  return `${hostname}${port}`;
}

/** The server in an address: null for `own`, undefined when it is no server's name. */
function serverIn(text: string, own: string): string | null | undefined {
  const server = parseServerName(text);
  return server === null ? undefined : server === own ? null : server;
}

/**
 * The person whom `raw` names on the server `own`: `anna`, `anna@tilee.example`, either with the `@` in
 * front that people write before a handle, in any case and with spaces around it. Null when it is no
 * address.
 */
export function parsePersonAddress(raw: string, own: string): PersonAddress | null {
  const text = raw.trim().replace(/^@/, '');
  const at = text.indexOf('@');
  const handle = (at === -1 ? text : text.slice(0, at)).toLowerCase();
  if (!HANDLE_PATTERN.test(handle)) return null;
  if (at === -1) return { handle, server: null };
  const server = serverIn(text.slice(at + 1), own);
  return server === undefined ? null : { handle, server };
}

/**
 * The tile of somebody that `raw` names on the server `own`: `@anna/budget`, or
 * `@anna@tilee.example/budget`. Null when it is no such address (an own tile's bare name is none).
 */
export function parseTileAddress(raw: string, own: string): TileAddress | null {
  const text = raw.trim();
  const slash = text.lastIndexOf('/');
  if (!text.startsWith('@') || slash === -1) return null;
  const widget = text.slice(slash + 1);
  const person = parsePersonAddress(text.slice(0, slash), own);
  return person && WIDGET_NAME_PATTERN.test(widget) ? { owner: person.handle, server: person.server, widget } : null;
}

/** `anna@tilee.example`; without a server the handle alone. */
export function personAddress(handle: string, server: string | null): string {
  return server === null ? handle : `${handle}@${server}`;
}

/** `@anna@tilee.example/budget`; without a server `@anna/budget`. */
export function tileAddress(owner: string, server: string | null, widget: string): string {
  return `@${personAddress(owner, server)}/${widget}`;
}
