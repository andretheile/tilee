// The settings of passkeys: whether the server offers them (PASSKEYS) and the signature
// algorithms it accepts, in order of preference (PASSKEY_ALGORITHMS).
// Kept apart from passkeys.ts so that the settings are read without the WebAuthn library.

/**
 * Every algorithm the setting may name, with its COSE number, which is what an authenticator and the
 * stored credential carry. ES256 and EdDSA are the default; RS256 only when the administrator adds it
 * (with 2048 to 4096 bits); the ML-DSA ones hold against quantum computers and are named here
 * because the library verifies them already (its version 14), so that an administrator can add them as
 * soon as authenticators make such keys; the hub refuses to start with one its Node cannot verify.
 */
export const PASSKEY_ALGORITHMS = {
  ES256: -7,
  EdDSA: -8,
  RS256: -257,
  'ML-DSA-44': -48,
  'ML-DSA-65': -49,
  'ML-DSA-87': -50,
} as const;

export type PasskeyAlgorithm = keyof typeof PASSKEY_ALGORITHMS;

/** Today ES256 and EdDSA, in that order. */
export const DEFAULT_PASSKEY_ALGORITHMS: readonly PasskeyAlgorithm[] = ['ES256', 'EdDSA'];

/** The ones that hold against quantum computers, which need a Node that verifies them. */
export const POST_QUANTUM: readonly PasskeyAlgorithm[] = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'];

/** What a server with passkeys switched on accepts (HubConfig.passkeys). */
export interface PasskeySettings {
  /** The algorithms it accepts, in order of preference; never empty. */
  algorithms: readonly PasskeyAlgorithm[];
}

/** A COSE number's name, as the setting writes it, or `COSE <n>` for one that is not in the table. */
export function algorithmName(cose: number): string {
  for (const [name, value] of Object.entries(PASSKEY_ALGORITHMS)) if (value === cose) return name;
  return `COSE ${cose}`;
}

/** PASSKEY_ALGORITHMS: names separated by commas, in order of preference; empty is the default. */
export function parsePasskeyAlgorithms(value: string | undefined): PasskeyAlgorithm[] {
  const raw = (value ?? '').trim();
  if (!raw) return [...DEFAULT_PASSKEY_ALGORITHMS];
  const names = Object.keys(PASSKEY_ALGORITHMS) as PasskeyAlgorithm[];
  const list: PasskeyAlgorithm[] = [];
  for (const part of raw.split(',')) {
    const word = part.trim();
    if (!word) continue;
    const name = names.find((known) => known.toLowerCase() === word.toLowerCase());
    if (!name) throw new Error(`PASSKEY_ALGORITHMS names algorithms separated by commas, from ${names.join(', ')}; "${word}" is not one of them`);
    if (!list.includes(name)) list.push(name);
  }
  if (list.length === 0) throw new Error(`PASSKEY_ALGORITHMS names at least one algorithm, such as ${DEFAULT_PASSKEY_ALGORITHMS.join(',')}`);
  return list;
}

/**
 * PASSKEYS=on switches passkeys on, for a server mode hub. A browser makes a passkey only for
 * a page in a secure context whose host is a name: https with a domain, or http on localhost (for a
 * hub on one's own computer). An address such as http://192.168.1.5 or an IP address can hold none,
 * so the hub refuses to start with passkeys on there rather than offer something that cannot work.
 */
export function parsePasskeySettings(on: boolean, algorithms: string | undefined, publicOrigin: string): PasskeySettings | null {
  // Read only when the switch is on: a word of a setting that does nothing stops no hub.
  if (!on) return null;
  const list = parsePasskeyAlgorithms(algorithms);
  const url = new URL(publicOrigin);
  const host = url.hostname;
  const ip = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[');
  const local = host === 'localhost' || host.endsWith('.localhost');
  if (ip || (!host.includes('.') && !local)) {
    throw new Error(`PASSKEYS=on needs PUBLIC_ORIGIN with a host name (a passkey belongs to a name, never to an IP address); got ${publicOrigin}`);
  }
  if (url.protocol !== 'https:' && !local) {
    throw new Error(`PASSKEYS=on needs PUBLIC_ORIGIN on https (or http://localhost on one's own computer): browsers make passkeys only there; got ${publicOrigin}`);
  }
  return { algorithms: list };
}
