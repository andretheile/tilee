// E-mail addresses: what counts as one, the form it is looked up in and the
// form mails go to, how a mail hides one, and the reference the log names it by.
//
// An address is trimmed and has at most 254 characters and exactly one `@`. The part before it has
// 1 to 64 printable ASCII characters, none of them a space or one of `"(),:;<>[\]`. The domain is
// converted to its ASCII form and has at least two labels, each a valid host label. Addresses are
// compared and looked up in lower case; mails go to the address as typed with the domain in lower
// case (and in its ASCII form, so that no relay needs SMTPUTF8).
//
// Nothing here ever writes an address into a log: a log line names one by `addressRef`, the first 8
// hexadecimal characters of an HMAC of its lower-case form.

import { createHmac } from 'node:crypto';
import { domainToASCII } from 'node:url';

const ADDRESS_MAX_LENGTH = 254;
const LOCAL_MAX_LENGTH = 64;

/** An address in its two forms (table `account_addresses`). */
export interface Address {
  /** Lower case, domain in ASCII: what is compared and looked up. */
  lookup: string;
  /** As typed, domain in lower case and in ASCII: what mails go to and the page shows. */
  display: string;
}

/** Printable ASCII without the space, and none of `"(),:;<>[\]` (nor a second `@`). */
const LOCAL_PART = /^[!#-'*+\-./0-9=?A-Z^-~]+$/;
/** A host label: letters, digits and `-`, not at either end, at most 63 characters. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The address in `raw`, or null when it is not one by the rules above (400 `invalid_address`). */
export function parseAddress(raw: unknown): Address | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length === 0 || text.length > ADDRESS_MAX_LENGTH) return null;
  const at = text.indexOf('@');
  if (at <= 0 || text.indexOf('@', at + 1) !== -1) return null;
  const local = text.slice(0, at);
  if (local.length > LOCAL_MAX_LENGTH || !LOCAL_PART.test(local)) return null;
  const typed = text.slice(at + 1);
  // URL's own conversion (UTS #46): Unicode to its xn-- form, lower case; '' when it is no domain.
  if (typed.length === 0 || /[\s/\\?#@[\]%:]/.test(typed)) return null;
  const domain = domainToASCII(typed.normalize('NFC')).toLowerCase();
  if (!domain || domain.length > 253) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return null;
  // A name whose last label is all digits is an IPv4 address, never a mail domain.
  if (/^\d+$/.test(labels.at(-1) ?? '')) return null;
  const display = `${local}@${domain}`;
  if (display.length > ADDRESS_MAX_LENGTH) return null;
  return { lookup: display.toLowerCase(), display };
}

/**
 * The address with all but its first letter and its domain hidden, such as `a•••@example.org`.
 * Always three dots, so that it does not say how long the part is.
 */
export function maskAddress(display: string): string {
  const at = display.lastIndexOf('@');
  const first = display.slice(0, 1);
  return `${first}•••@${display.slice(at + 1)}`;
}

/** The key that addresses are referred to by in logs and in the limits per address, from the hub's secret. */
export function addressKey(secret: Buffer): Buffer {
  return createHmac('sha256', secret).update('mail address references v1').digest();
}

/** The full HMAC of an address's lower-case form. */
export function addressHash(key: Buffer, address: Address | string): string {
  return createHmac('sha256', key)
    .update(typeof address === 'string' ? address : address.lookup)
    .digest('hex');
}

/**
 * The form the limits per address count an address under:
 * its lower-case form without what follows a `+` in the part before the `@`, so that `anna+1@` and
 * `anna+2@`, which reach one mailbox, are one address there.
 */
export function limitForm(address: Address): string {
  const at = address.lookup.lastIndexOf('@');
  const local = address.lookup.slice(0, at);
  const plus = local.indexOf('+');
  return plus > 0 ? `${local.slice(0, plus)}${address.lookup.slice(at)}` : address.lookup;
}

/** What a log line names an address by: the first 8 hexadecimal characters of its HMAC. */
export function addressRef(key: Buffer, address: Address | string): string {
  return addressHash(key, address).slice(0, 8);
}

/** `Name <address>` (MAIL_FROM), or a bare address; null when it is neither. */
export function parseMailbox(raw: string): { name: string; address: Address } | null {
  const text = raw.trim();
  const angled = /^(.*?)\s*<([^<>]*)>$/.exec(text);
  const name = (angled ? angled[1]! : '').trim().replace(/^"(.*)"$/, '$1').trim();
  const address = parseAddress(angled ? angled[2] : text);
  if (!address || /[\r\n"<>\\]/.test(name)) return null;
  return { name, address };
}
