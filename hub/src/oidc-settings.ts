// The identity providers a server offers for signing in (OIDC_FILE): the file's rules, read once at
// start. Kept apart from oidc.ts, which speaks the protocol, so that the settings are read without it.
//
// The file is JSON: { "providers": [ { "id", "name", "issuer", "clientId", "clientSecret",
// "mailProven" } ] }. Anything else in it, or a file that cannot be read or parsed, stops the start
// with a sentence that names the fix; no sentence ever holds a value of the file but a provider's id.

import fs from 'node:fs';

/** One provider as the file names it. */
export interface OidcProvider {
  /** In the paths and the database: `^[a-z0-9][a-z0-9-]{0,19}$`, unique in the file. */
  id: string;
  /** What the button says after "Continue with": 1 to 40 characters. */
  name: string;
  /** Exactly as written: an ID token's `iss` must be this string. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The operator's word that an address this provider reports as verified is proven. */
  mailProven: boolean;
}

/** What a server with OIDC_FILE offers (HubConfig.oidc). */
export interface OidcSettings {
  /** In the file's order; never empty. */
  providers: readonly OidcProvider[];
}

export const OIDC_PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,19}$/;
/** At most this many providers in the file. */
export const MAX_OIDC_PROVIDERS = 8;
/** A file larger than this is no provider list. */
const MAX_FILE_BYTES = 64 * 1024;
const KEYS = new Set(['id', 'name', 'issuer', 'clientId', 'clientSecret', 'mailProven']);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

const SEE = '(docker/README.md, "Sign-in with an identity provider")';

/**
 * Whether `raw` is an issuer the hub takes: an https origin with an optional path, without a query, a
 * fragment or credentials; or, for a test's stand-in on this machine, http on 127.0.0.1 or localhost
 * with an optional port (the rule TELEGRAM_API_URL has).
 */
export function issuerFits(raw: string): boolean {
  if (raw.includes('?') || raw.includes('#') || CONTROL.test(raw) || /\s/.test(raw)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return url.hostname !== '';
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
}

function fail(sentence: string): never {
  throw new Error(`OIDC_FILE: ${sentence} ${SEE}`);
}

/** One provider of the file, checked; `at` names it in a sentence (its id once it is known to fit). */
function parseProvider(value: unknown, index: number): OidcProvider {
  const at = `provider ${index + 1}`;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${at} must be an object with "id", "name", "issuer", "clientId" and "clientSecret"`);
  const entry = value as Record<string, unknown>;
  for (const key of Object.keys(entry)) if (!KEYS.has(key)) fail(`${at} has a field the hub does not know; take it out (the fields are id, name, issuer, clientId, clientSecret and mailProven)`);
  if (typeof entry.id !== 'string' || !OIDC_PROVIDER_ID.test(entry.id)) fail(`${at} needs an "id" of 1 to 20 lowercase letters, digits and hyphens, starting with a letter or digit`);
  const id = entry.id;
  const named = `the provider "${id}"`;
  if (typeof entry.name !== 'string' || entry.name.trim() !== entry.name || [...entry.name].length < 1 || [...entry.name].length > 40 || CONTROL.test(entry.name)) {
    fail(`${named} needs a "name" of 1 to 40 characters, what the sign-in button says after "Continue with"`);
  }
  if (typeof entry.issuer !== 'string' || !issuerFits(entry.issuer)) {
    fail(`${named} needs an "issuer" that is an https address without a query or a fragment, exactly as the provider names itself`);
  }
  if (typeof entry.clientId !== 'string' || entry.clientId.length < 1 || entry.clientId.length > 512 || CONTROL.test(entry.clientId)) {
    fail(`${named} needs a "clientId", the client id the provider gave for this server`);
  }
  if (typeof entry.clientSecret !== 'string' || entry.clientSecret.length < 1 || entry.clientSecret.length > 4096 || CONTROL.test(entry.clientSecret)) {
    fail(`${named} needs a "clientSecret", the client secret the provider gave for this server`);
  }
  if (entry.mailProven !== undefined && typeof entry.mailProven !== 'boolean') fail(`${named} has a "mailProven" that is not true or false`);
  return { id, name: entry.name, issuer: entry.issuer, clientId: entry.clientId, clientSecret: entry.clientSecret, mailProven: entry.mailProven === true };
}

/**
 * OIDC_FILE: the providers in the file it names, or null while it is not set (the feature is off).
 * It needs PUBLIC_ORIGIN on https, or plain http on localhost or 127.0.0.1 for a trial on one's own
 * computer: elsewhere on plain http a flow's cookies can have neither `__Host-` nor `Secure`, and a
 * sibling host could set one.
 */
export function parseOidcFile(value: string | undefined, publicOrigin: string): OidcSettings | null {
  const file = (value ?? '').trim();
  if (!file) return null;
  const origin = new URL(publicOrigin);
  if (origin.protocol !== 'https:' && origin.hostname !== 'localhost' && origin.hostname !== '127.0.0.1') {
    throw new Error(`OIDC_FILE needs PUBLIC_ORIGIN on https (or http://localhost on one's own computer): on plain http the cookies of a sign-in through a provider cannot be kept from other hosts; set PUBLIC_ORIGIN to the https address people open, got ${publicOrigin} ${SEE}`);
  }
  let text: string;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw Object.assign(new Error('not a file'), { code: 'not a file' });
    if (stat.size > MAX_FILE_BYTES) throw Object.assign(new Error('too large'), { code: 'more than 64 KB' });
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`OIDC_FILE ${file} cannot be read by the hub's user (${(error as NodeJS.ErrnoException).code ?? 'error'}): it holds the identity providers and must be readable by the user the hub runs as ${SEE}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser's words may quote the file, and so a secret: never said.
    fail(`${file} is not JSON; it is { "providers": [ ... ] }`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) fail(`${file} must be an object { "providers": [ ... ] }`);
  const top = parsed as Record<string, unknown>;
  for (const key of Object.keys(top)) if (key !== 'providers') fail(`${file} has a field beside "providers"; take it out`);
  if (!Array.isArray(top.providers) || top.providers.length === 0) fail(`${file} names no provider in "providers"; leave OIDC_FILE unset to offer none`);
  if (top.providers.length > MAX_OIDC_PROVIDERS) fail(`${file} names more than ${MAX_OIDC_PROVIDERS} providers`);
  const providers = top.providers.map(parseProvider);
  const ids = new Set<string>();
  const issuers = new Set<string>();
  for (const provider of providers) {
    if (ids.has(provider.id)) fail(`the id "${provider.id}" is named twice; each provider has an id of its own`);
    // An identity is tied to its issuer and subject: two providers of one issuer would be one way in under two names.
    if (issuers.has(provider.issuer)) fail(`the provider "${provider.id}" has the issuer of another provider; each issuer is named once`);
    ids.add(provider.id);
    issuers.add(provider.issuer);
  }
  return { providers };
}
