// The settings of apps with access: whether people may let an AI app of their own use their board
// through the hub's MCP endpoint (MCP), and where such an app's sign-in may send a person back
// (MCP_REDIRECT_HOSTS). Kept apart from config.ts so that the rules of both are in one place, and
// so that the endpoint and the authorization server read them without the rest of the config.
//
// MCP=on is for a server mode hub whose PUBLIC_ORIGIN is https: an app's vendor reaches the board
// from its own cloud, and its tokens travel there. Plain http is taken only on this machine
// (localhost, 127.0.0.1, [::1]), for trying it; on any other address the hub refuses to start. The
// hub is its own authorization server, so the issuer is PUBLIC_ORIGIN itself (no path), and the one
// resource it guards is PUBLIC_ORIGIN + /api/mcp.
//
// MCP_REDIRECT_HOSTS names entries, separated by commas: a host name, or a host name with a path
// (`oauth-redirect.googleusercontent.com/r/<project>`). An app may send a person back only to an https
// address on a listed host, matched exactly (no subdomain, no port of its own, no user name), and,
// for an entry with a path, only when the address's path is that path or lies below it, in whole
// segments. The path is compared on the address as the URL parser reads it, so that dot segments
// and their encoded forms cannot step out of it, and below such a path an encoded slash, backslash
// or dot is refused, for a relay that would decode it. `loopback` adds apps on the person's own
// computer (http or https on localhost, 127.0.0.1 or [::1], any port); `*` any https host. Not set,
// the three hosts Claude and ChatGPT return to. Google's relay host for Gemini is not among them: it
// passes a code on to whichever Google project the address's path names, so the bare host would
// admit anybody's project; the server's owner adds it with the path of their project. The list is
// read only while MCP is on, so that a word in a setting that does nothing stops no hub.

/** The MCP endpoint, the one resource the hub's tokens are for. */
export const MCP_PATH = '/api/mcp';

/** The consent page an app's sign-in starts at. */
export const AUTHORIZE_PATH = '/oauth/authorize';

/** Where Claude and ChatGPT send a person back after their sign-in at the hub. */
export const DEFAULT_REDIRECT_HOSTS: readonly string[] = ['claude.ai', 'claude.com', 'chatgpt.com'];

/** An entry of MCP_REDIRECT_HOSTS: a host name in lower case, and the path below which an address must lie, or null for the whole host. */
export interface RedirectHost {
  host: string;
  path: string | null;
}

/** What a server with MCP=on offers (HubConfig.mcp). */
export interface McpSettings {
  /** PUBLIC_ORIGIN, as the authorization server's documents name it. */
  issuer: string;
  /** PUBLIC_ORIGIN + MCP_PATH. */
  resource: string;
  /** The entries of MCP_REDIRECT_HOSTS, without `loopback` and `*`. */
  redirectHosts: readonly RedirectHost[];
  /** `*`: any https host. */
  anyHost: boolean;
  /** `loopback`: apps on the person's own computer. */
  loopback: boolean;
}

/** A host name as the list takes it: letters, digits, hyphens and dots, with at least one dot. */
const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** A segment of an entry's path: what a URL keeps as it is, no percent sign. */
const PATH_SEGMENT = /^[A-Za-z0-9._~!$&'()*+,;=:@-]+$/;
/** An encoded slash, backslash or dot. */
const ENCODED_SEPARATOR = /%(?:2f|5c|2e)/i;

/** The host names of this machine, as URL.hostname writes them. */
function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * MCP and MCP_REDIRECT_HOSTS. Null while MCP is off. Throws, with a sentence that names the fix, for
 * PUBLIC_ORIGIN on plain http other than this machine, and for a word of the list that is no host name.
 */
export function parseMcpSettings(on: boolean, hosts: string | undefined, publicOrigin: string): McpSettings | null {
  if (!on) return null;
  const origin = new URL(publicOrigin);
  if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && isLoopbackHost(origin.hostname))) {
    throw new Error(`MCP=on needs PUBLIC_ORIGIN on https (or http://localhost on one's own computer, for trying it): an app's vendor reaches the board from its own servers and keeps its tokens there; got ${publicOrigin}`);
  }
  const raw = (hosts ?? '').trim();
  const words = raw === '' ? [...DEFAULT_REDIRECT_HOSTS] : raw.split(',').map((w) => w.trim()).filter((w) => w !== '');
  if (words.length === 0) throw new Error('MCP_REDIRECT_HOSTS names host names separated by commas, such as claude.ai,claude.com; or leave it unset');
  const redirectHosts: RedirectHost[] = [];
  let anyHost = false;
  let loopback = false;
  for (const word of words) {
    const lower = word.toLowerCase();
    if (lower === '*') anyHost = true;
    else if (lower === 'loopback') loopback = true;
    else {
      const entry = redirectEntry(word);
      if (!entry) {
        throw new Error(`MCP_REDIRECT_HOSTS names host names, or host names with a path (such as claude.ai or oauth-redirect.googleusercontent.com/r/my-project), separated by commas, "loopback" or "*"; "${word}" is none of them`);
      }
      if (!redirectHosts.some((e) => e.host === entry.host && e.path === entry.path)) redirectHosts.push(entry);
    }
  }
  return { issuer: origin.origin, resource: `${origin.origin}${MCP_PATH}`, redirectHosts, anyHost, loopback };
}

/** An entry of the list: a host name, in lower case, and a path of whole segments without a slash at its end; null when it is not one. */
function redirectEntry(word: string): RedirectHost | null {
  const slash = word.indexOf('/');
  const host = (slash === -1 ? word : word.slice(0, slash)).toLowerCase();
  if (!HOST_NAME.test(host)) return null;
  if (slash === -1) return { host, path: null };
  const path = word.slice(slash).replace(/\/+$/, '');
  if (path === '') return { host, path: null };
  const segments = path.slice(1).split('/');
  if (!segments.every((segment) => PATH_SEGMENT.test(segment) && segment !== '.' && segment !== '..')) return null;
  return { host, path };
}

/**
 * Whether an app may send a person back to `uri`: on this machine (http or https, any port) only with
 * `loopback`; elsewhere https only, with no port of its own and no user name, on a listed host (at
 * or below the entry's path when it has one) or any host with `*`.
 */
export function redirectHostAllowed(settings: McpSettings, uri: URL): boolean {
  if (uri.username !== '' || uri.password !== '') return false;
  if (isLoopbackHost(uri.hostname)) return settings.loopback && (uri.protocol === 'http:' || uri.protocol === 'https:');
  if (uri.protocol !== 'https:' || uri.port !== '') return false;
  if (settings.anyHost) return true;
  const host = uri.hostname.toLowerCase();
  const path = uri.pathname;
  return settings.redirectHosts.some(
    (entry) => entry.host === host && (entry.path === null || ((path === entry.path || path.startsWith(`${entry.path}/`)) && !ENCODED_SEPARATOR.test(path.slice(entry.path.length)))),
  );
}
