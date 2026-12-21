// Who an app is, and where it may send a person back (apps with access, oauth-api.ts):
//
// - An app whose client id is an https address identifies itself by the metadata document at that
//   address (OAuth Client ID Metadata Document). The address has a path, and no user name, query,
//   fragment or dot segment; it is written as the URL parser writes it; at most 300 characters.
//   Its host is none of the hub's own (the page's, the tiles', a site's host name of its own, by name
//   whatever the port), where any account can publish a file: the consent page would show the
//   server's own name as the app's. The document is fetched only while a signed-in person looks at or decides an app's request
//   (GET and POST /api/oauth/authorization), so that only an account can make the hub fetch: with
//   fetchBounded (gallery-fetch.ts), from public addresses only, pinned to the address checked, no
//   redirect, no credentials, 5 seconds, 16 KB, client name Tilee-client-metadata/1. One fetch per
//   address at a time (a second look waits for the first), at most four at once in the whole hub,
//   and one at a time for an account: a look from an account whose other look is still fetching is
//   refused for that account alone, so that a few slow addresses of one account cannot hold all four.
//   A look that finds the four taken waits for one, at most as long as a fetch may take; at most
//   eight wait, and a look beyond them, or one whose wait runs out, is refused (try again).
// - The document must be a JSON object whose `client_id` is the address exactly, with 1 to 10
//   `redirect_uris`, each https or http on this machine and without a fragment. When it has
//   `token_endpoint_auth_methods_supported`, that list must hold "none" (the app picks from what both
//   sides know; ChatGPT's also names private_key_jwt, as its singular preference does); without it,
//   `token_endpoint_auth_method` must be absent, "none", or a list that holds "none". Such an app is
//   always public here. `client_name` is cleaned to one line of at most 80 characters, the address's host
//   when it has none. Everything else in it is ignored, and nothing it names is fetched.
// - It is kept an hour (oauth_clients.fetched_at). After that the next look fetches it again, and
//   when that fails the request is refused (fail closed): what is kept is not used past its hour.
//   Grants made earlier go on working; their tokens never fetch.
// - An app that registered (POST /api/oauth/register, RFC 7591) is known by its `mc_` id alone.
//
// A registration is read here too (registration): `redirect_uris` (1 to 5; each https at an address
// MCP_REDIRECT_HOSTS allows, or http on this machine with `loopback`; no fragment), `client_name`,
// `token_endpoint_auth_method` (none, client_secret_basic, client_secret_post; absent is
// client_secret_basic, as the RFC says), `grant_types` (its values other than authorization_code and
// refresh_token are dropped; at least one of the two is left) and `response_types` (holding code;
// the others are dropped). The answer names what was taken (RFC 7591 3.2.1). Everything else is
// ignored; `logo_uri` and `client_uri` are never fetched. A return address that is not allowed is
// logged by its host (`oauth.redirect-host-refused host=…`), and by its path too when the host is
// listed with paths only (`path=…`), so that the operator learns which entry to add.
//
// The return address of an authorization (returnAddress): the one asked, which must be one the app
// named, character for character; on this machine its port may differ (RFC 8252); left out only
// when the app named exactly one. Its host must be allowed now, whatever it was when the app
// registered. Nothing here logs a token, a code, a secret or a document's body.

import { z } from 'zod';
import { FetchFailure, fetchBounded } from './gallery-fetch.ts';
import { redirectHostAllowed, type McpSettings } from './mcp-settings.ts';
import { PUBLIC_ONLY, systemLookup, type AddressPolicy, type Lookup } from './net-guard.ts';
import type { ClientAuthMethod, OauthClient, OauthStore } from './oauth-store.ts';

/** How the documents are fetched; the tests give a stand-in's authority and address. */
export interface ClientFetchOptions {
  policy?: AddressPolicy;
  lookup?: Lookup;
  ca?: string | Buffer | (string | Buffer)[];
  timeoutMs?: number;
}

/** A metadata document is kept this long, then fetched again at its next use. */
export const METADATA_KEEP_MS = 3_600_000;
/** A metadata document's address has at most this many characters. */
export const METADATA_URL_MAX = 300;
/** A metadata document has at most this many bytes. */
export const METADATA_MAX_BYTES = 16 * 1024;
/** At most this many documents are fetched at once, in the whole hub. */
const FETCHES_AT_ONCE = 4;
/** At most this many looks wait for one of the fetches; each is another account's. */
const WAITING_MAX = 8;
const FETCH_TIMEOUT_MS = 5_000;
const METADATA_CLIENT = 'Tilee-client-metadata/1';
/** An app's name as the consent page and Settings show it. */
const NAME_MAX = 80;
/** A return address has at most this many characters. */
const RETURN_ADDRESS_MAX = 2_000;
/** The id of a registered app (oauth-store.ts). */
const REGISTERED_ID = /^mc_[A-Za-z0-9_-]{22}$/;

type Resolved = { ok: true; client: OauthClient } | { ok: false; problem: 'unknown_app' | 'app_unreadable'; detail: string };
const BUSY: Resolved = { ok: false, problem: 'app_unreadable', detail: 'other apps are being looked up right now; try again in a moment' };

/** The host names of this machine, as URL.hostname writes them. */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** A host name as the hub compares hosts (hosts.ts, site-hosts.ts): lower case, without a dot at its end. */
export function hostName(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, '');
}

/** Letters a name shows as nothing or that turn the text around, and the line breaks of Unicode. */
const NAME_HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const NAME_BREAKS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]+/g;

/** An app's own name as one line of at most 80 characters; `fallback` when nothing is left. */
export function cleanAppName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const line = raw.replace(NAME_HIDDEN, '').replace(NAME_BREAKS, ' ').trim();
  const name = Array.from(line).slice(0, NAME_MAX).join('').trim();
  return name === '' ? fallback : name;
}

/** Why `clientId` is no metadata document's address, or null when it is one. */
export function metadataAddressProblem(clientId: string): string | null {
  if (clientId.length > METADATA_URL_MAX) return `its address is longer than ${METADATA_URL_MAX} characters`;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return 'it is no address';
  }
  if (url.protocol !== 'https:') return 'its address is not https';
  if (url.username !== '' || url.password !== '') return 'its address carries a name or a password';
  if (clientId.includes('?') || clientId.includes('#')) return 'its address has a query or a fragment';
  if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(clientId.slice(url.origin.length))) return 'its address has a dot segment';
  if (url.pathname === '/' || url.pathname === '') return 'its address has no path';
  if (url.href !== clientId) return 'its address is not written as an address is (lower-case host, no default port)';
  return null;
}

/**
 * A return address as an app may name one: https, or http or https on this machine; no name, no
 * password, no fragment. Null when it is none. Whether its host is allowed is another question.
 */
function returnAddressForm(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > RETURN_ADDRESS_MAX || raw.includes('#')) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '') return null;
  if (url.protocol === 'https:') return url;
  return url.protocol === 'http:' && isLoopbackHost(url.hostname) ? url : null;
}

/** Whether `asked` is `named`, character for character, or on this machine the same but for its port. */
function sameReturnAddress(named: string, raw: string, asked: URL): boolean {
  if (named === raw) return true;
  if (!isLoopbackHost(asked.hostname)) return false;
  const known = returnAddressForm(named);
  return known !== null && known.protocol === asked.protocol && known.hostname === asked.hostname && known.pathname === asked.pathname && known.search === asked.search;
}

/** What a registration asks for, as the store takes it, and what the answer says back. */
export interface Registration {
  name: string;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
  grantTypes: ('authorization_code' | 'refresh_token')[];
}

/** RFC 7591's errors. */
export interface RegistrationRefusal {
  error: 'invalid_redirect_uri' | 'invalid_client_metadata';
  description: string;
}

const GRANT_TYPES = ['authorization_code', 'refresh_token'] as const;
const AUTH_METHODS = ['none', 'client_secret_basic', 'client_secret_post'] as const;

const registrationSchema = z.object({
  redirect_uris: z.array(z.unknown()).min(1).max(5),
  client_name: z.unknown().optional(),
  token_endpoint_auth_method: z.enum(AUTH_METHODS).optional(),
  grant_types: z.array(z.string()).min(1).max(10).optional(),
  response_types: z.array(z.string()).min(1).max(5).optional(),
});

const documentSchema = z.object({
  client_id: z.string(),
  client_name: z.unknown().optional(),
  redirect_uris: z.array(z.unknown()).min(1).max(10),
  token_endpoint_auth_method: z.union([z.string(), z.array(z.string())]).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

export class ClientDocuments {
  readonly #store: OauthStore;
  readonly #settings: McpSettings;
  readonly #policy: AddressPolicy;
  readonly #lookup: Lookup;
  readonly #ca: string | Buffer | (string | Buffer)[] | undefined;
  readonly #timeoutMs: number;
  readonly #log: (line: string) => void;
  readonly #now: () => number;
  /** Whether a host name (hostName) is one of the hub's own. */
  readonly #ownHost: (name: string) => boolean;
  /** The fetches going on, by address: a second look at the same address waits for the first. */
  readonly #fetching = new Map<string, Promise<Resolved>>();
  /** The accounts whose look fetches or waits for a fetch now: one each. */
  readonly #accounts = new Set<string>();
  /** The fetches running, at most FETCHES_AT_ONCE, and the looks waiting for one, first come first. */
  #running = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(options: { store: OauthStore; settings: McpSettings; fetch?: ClientFetchOptions; log: (line: string) => void; now?: () => number; ownHost: (name: string) => boolean }) {
    this.#store = options.store;
    this.#settings = options.settings;
    this.#policy = options.fetch?.policy ?? PUBLIC_ONLY;
    this.#lookup = options.fetch?.lookup ?? systemLookup(FETCH_TIMEOUT_MS);
    this.#ca = options.fetch?.ca;
    this.#timeoutMs = options.fetch?.timeoutMs ?? FETCH_TIMEOUT_MS;
    this.#log = options.log;
    this.#now = options.now ?? Date.now;
    this.#ownHost = options.ownHost;
  }

  /**
   * The app of `clientId`: a registered one as the store has it; one with a metadata document as kept
   * within its hour, or else as fetched now. `unknown_app` for an id that is neither, a registered
   * one that is gone, or an address that is no document's; `app_unreadable` when the document could
   * not be fetched or is not one, or when `account` (the signed-in person who looks) has another
   * look fetching, or the hub has no room for the fetch in time.
   */
  async resolve(clientId: string, account: string): Promise<Resolved> {
    if (!clientId.startsWith('https:')) {
      const client = REGISTERED_ID.test(clientId) ? this.#store.client(clientId) : null;
      return client && client.kind === 'registered' ? { ok: true, client } : { ok: false, problem: 'unknown_app', detail: 'no app is registered with this id' };
    }
    const problem = metadataAddressProblem(clientId);
    if (problem) return { ok: false, problem: 'unknown_app', detail: problem };
    if (this.#ownHost(hostName(new URL(clientId).hostname))) return { ok: false, problem: 'unknown_app', detail: "its address is on this server's own host, where people publish files of their own" };
    const kept = this.#store.client(clientId);
    if (kept && kept.kind === 'metadata' && kept.fetchedAt !== null && this.#now() - kept.fetchedAt < METADATA_KEEP_MS) return { ok: true, client: kept };
    const going = this.#fetching.get(clientId);
    if (going) return going;
    if (this.#accounts.has(account)) return { ok: false, problem: 'app_unreadable', detail: 'another app of yours is being looked up right now; try again in a moment' };
    if (this.#running >= FETCHES_AT_ONCE && this.#waiting.length >= WAITING_MAX) return BUSY;
    this.#accounts.add(account);
    const fetching = this.#fetchInTurn(clientId).finally(() => {
      this.#fetching.delete(clientId);
      this.#accounts.delete(account);
    });
    this.#fetching.set(clientId, fetching);
    return fetching;
  }

  /** The fetch of `clientId` once one of the four is free, or BUSY when none is within a fetch's time. */
  async #fetchInTurn(clientId: string): Promise<Resolved> {
    if (!(await this.#turn())) return BUSY;
    try {
      return await this.#fetch(clientId);
    } finally {
      // The place goes to the look that waited longest, or is free again.
      const next = this.#waiting.shift();
      if (next) next();
      else this.#running -= 1;
    }
  }

  #turn(): Promise<boolean> {
    if (this.#running < FETCHES_AT_ONCE) {
      this.#running += 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const given = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      // Every fetch running ends within its time, so a look that waits that long finds the hub busy.
      const timer = setTimeout(() => {
        const at = this.#waiting.indexOf(given);
        if (at >= 0) this.#waiting.splice(at, 1);
        resolve(false);
      }, this.#timeoutMs);
      timer.unref();
      this.#waiting.push(given);
    });
  }

  async #fetch(clientId: string): Promise<Resolved> {
    const url = new URL(clientId);
    let bytes: Uint8Array;
    try {
      bytes = await fetchBounded(url, {
        policy: this.#policy,
        lookup: this.#lookup,
        timeoutMs: this.#timeoutMs,
        maxBytes: METADATA_MAX_BYTES,
        ...(this.#ca ? { ca: this.#ca } : {}),
        client: METADATA_CLIENT,
        accept: 'application/json',
        what: "the app's metadata document",
      });
    } catch (error) {
      return { ok: false, problem: 'app_unreadable', detail: error instanceof FetchFailure ? error.message : `${url.hostname} could not be reached` };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      return { ok: false, problem: 'app_unreadable', detail: "the app's metadata document is not JSON" };
    }
    const parsed = documentSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, problem: 'app_unreadable', detail: "the app's metadata document needs client_id and 1 to 10 redirect_uris" };
    const document = parsed.data;
    if (document.client_id !== clientId) return { ok: false, problem: 'app_unreadable', detail: "the app's metadata document names another client_id than its own address" };
    const supported = document.token_endpoint_auth_methods_supported;
    const method = document.token_endpoint_auth_method;
    if (supported !== undefined) {
      if (!supported.includes('none')) return { ok: false, problem: 'app_unreadable', detail: 'an app with a metadata document has no secret here: its token_endpoint_auth_methods_supported must hold "none"' };
    } else if (method !== undefined && method !== 'none' && !(Array.isArray(method) && method.includes('none'))) {
      return { ok: false, problem: 'app_unreadable', detail: 'an app with a metadata document has no secret here: its token_endpoint_auth_method must be "none"' };
    }
    const redirectUris: string[] = [];
    for (const uri of document.redirect_uris) {
      const form = returnAddressForm(uri);
      if (!form) return { ok: false, problem: 'app_unreadable', detail: "a return address of the app's metadata document is not https (or http on this machine), or has a fragment" };
      if (!redirectUris.includes(uri as string)) redirectUris.push(uri as string);
    }
    const client = this.#store.keepMetadataClient({ id: clientId, name: cleanAppName(document.client_name, url.host), redirectUris });
    return { ok: true, client };
  }

  /**
   * The return address of an authorization: `asked` (null when the request has none) among those
   * the app named, on a host allowed now. A host that is not allowed is logged.
   */
  returnAddress(client: OauthClient, asked: string | null): { ok: true; uri: string; host: string; loopback: boolean } | { ok: false; detail: string } {
    let url: URL | null;
    if (asked === null) {
      if (client.redirectUris.length !== 1) return { ok: false, detail: 'the app names several return addresses, and the request says none' };
      url = returnAddressForm(client.redirectUris[0]);
    } else {
      url = returnAddressForm(asked);
      if (url && !client.redirectUris.some((named) => sameReturnAddress(named, asked, url!))) return { ok: false, detail: 'the request names a return address the app did not name' };
    }
    if (!url) return { ok: false, detail: 'the return address is not https (or http on this machine), or has a fragment' };
    if (!redirectHostAllowed(this.#settings, url)) {
      this.#refusedHost(url);
      return { ok: false, detail: `this server does not send people back to ${url.host}` };
    }
    // The address as it was asked: on this machine with the port the app listens on now.
    return { ok: true, uri: asked ?? client.redirectUris[0]!, host: url.host, loopback: isLoopbackHost(url.hostname) };
  }

  /** A registration's body, read as RFC 7591 says and as this server allows. */
  registration(raw: unknown): { ok: true; registration: Registration } | ({ ok: false } & RegistrationRefusal) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'invalid_client_metadata', description: 'the body is a JSON object of client metadata' };
    const uris = (raw as { redirect_uris?: unknown }).redirect_uris;
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5) return { ok: false, error: 'invalid_redirect_uri', description: 'redirect_uris lists 1 to 5 return addresses' };
    const parsed = registrationSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { ok: false, error: 'invalid_client_metadata', description: `${issue?.path.map(String).join('.') || 'the body'}: ${issue?.message ?? 'not as RFC 7591 says'}` };
    }
    const body = parsed.data;
    const redirectUris: string[] = [];
    for (const uri of body.redirect_uris) {
      const url = returnAddressForm(uri);
      if (!url) return { ok: false, error: 'invalid_redirect_uri', description: 'each return address is https (or http on this machine), without a name, a password or a fragment' };
      if (!redirectHostAllowed(this.#settings, url)) {
        this.#refusedHost(url);
        return { ok: false, error: 'invalid_redirect_uri', description: `this server does not send people back to ${url.host}` };
      }
      if (!redirectUris.includes(uri as string)) redirectUris.push(uri as string);
    }
    if (body.response_types !== undefined && !body.response_types.includes('code')) {
      return { ok: false, error: 'invalid_client_metadata', description: 'response_types holds "code": this server knows the authorization code flow only' };
    }
    const grantTypes = body.grant_types ? GRANT_TYPES.filter((t) => body.grant_types!.includes(t)) : [...GRANT_TYPES];
    if (grantTypes.length === 0) return { ok: false, error: 'invalid_client_metadata', description: 'grant_types holds authorization_code: this server knows the authorization code flow only' };
    return {
      ok: true,
      registration: {
        name: cleanAppName(body.client_name, new URL(redirectUris[0]!).host),
        redirectUris,
        authMethod: body.token_endpoint_auth_method ?? 'client_secret_basic',
        grantTypes,
      },
    };
  }

  /** Logs a line of the authorization server: never a token, a code or a secret. */
  log(line: string): void {
    this.#log(line);
  }

  #refusedHost(url: URL): void {
    // On a host listed with paths only, the path says which entry is missing (such as Gemini's project).
    const entries = this.#settings.redirectHosts.filter((entry) => entry.host === url.hostname.toLowerCase());
    const byPath = entries.length > 0 && entries.every((entry) => entry.path !== null);
    this.#log(`oauth.redirect-host-refused host=${url.host}${byPath ? ` path=${url.pathname.slice(0, 200)}` : ''}`);
  }
}
