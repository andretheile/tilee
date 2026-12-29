// Full addresses: how a person and a tile are named across servers. On its own server a person is
// `anna` and a tile somebody else shares `@anna/budget`; any server may know them as `anna@tilee.example`
// and `@anna@tilee.example/budget`. An address that names the server it is read on is the short one: every
// reader here is told its own server's name and gives `server: null` for it, so that one person or
// tile never has two names in what is stored.
//
// A server's name is the host of its public address as a URL has it: lower case, umlauts in their
// `xn--` form, with `:port` unless it is 443. docs/test-vectors/addresses.json holds the cases that every
// program reading an address is held to. Nothing here is an e-mail address, though one looks alike.

import { OPERATOR_TEXT_ADDRESSES } from './operator-texts.ts';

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

/** A person: their handle, and the server they are on (`null`: this one). */
export interface PersonAddress {
  handle: string;
  server: string | null;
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

/** `anna@tilee.example`; without a server the handle alone. */
export function personAddress(handle: string, server: string | null): string {
  return server === null ? handle : `${handle}@${server}`;
}

/**
 * Handles that would collide with a path of the shell, refused at sign-up,
 * and every handle shorter than 3 characters. An account that already has such a handle keeps it;
 * it cannot switch its page on, because `/<handle>` belongs to the shell.
 */
const RESERVED_HANDLES: readonly string[] = [
  'api', 'p', 's', 'w', 'a', 'assets', 'invite', 'reset', 'shared', 'lists', 'widget', 'settings', 'library', 'explore',
  'admin', 'login', 'logout', 'about', 'help', 'static', 'favicon.ico', 'robots.txt', 'local',
  // The first visit's page, and the page for a forgotten password.
  'welcome', 'forgot',
  // The privacy notice.
  'privacy',
  // Names of the system's own containers and
  // services, so that no account's name can be mistaken for one of them.
  'hub', 'embed', 'provisioner', 'workspace', 'board', 'traefik',
  // The gallery's page.
  'gallery',
  // The plain chat.
  'chat',
  // Open registration page.
  'signup',
  // The help's German address (`help` is above).
  'hilfe',
  // How to have a Tilee of one's own.
  'selfhost',
  // The addresses of the operator's other texts.
  ...OPERATOR_TEXT_ADDRESSES.imprint,
  ...OPERATOR_TEXT_ADDRESSES.terms,
];

export function isReservedHandle(handle: string): boolean {
  return handle.length < 3 || RESERVED_HANDLES.includes(handle);
}
