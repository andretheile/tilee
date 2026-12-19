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
// MCP_REDIRECT_HOSTS names host names, separated by commas; an app may send a person back only to an
// https address on one of them, matched exactly (no subdomain, no port of its own, no user name).
// `loopback` adds apps on the person's own computer (http or https on localhost, 127.0.0.1 or
// [::1], any port); `*` any https host. Not set, the four hosts the vendors' apps return to today.
// The list is read only while MCP is on, so that a word in a setting that does nothing stops no hub.

/** The MCP endpoint, the one resource the hub's tokens are for. */
export const MCP_PATH = '/api/mcp';

/** The consent page an app's sign-in starts at. */
export const AUTHORIZE_PATH = '/oauth/authorize';

/** Where Claude, ChatGPT and Gemini send a person back after their sign-in at the hub. */
export const DEFAULT_REDIRECT_HOSTS: readonly string[] = ['claude.ai', 'claude.com', 'chatgpt.com', 'oauth-redirect.googleusercontent.com'];

/** What a server with MCP=on offers (HubConfig.mcp). */
export interface McpSettings {
  /** PUBLIC_ORIGIN, as the authorization server's documents name it. */
  issuer: string;
  /** PUBLIC_ORIGIN + MCP_PATH. */
  resource: string;
  /** The host names of MCP_REDIRECT_HOSTS, in lower case, without `loopback` and `*`. */
  redirectHosts: readonly string[];
  /** `*`: any https host. */
  anyHost: boolean;
  /** `loopback`: apps on the person's own computer. */
  loopback: boolean;
}

/** A host name as the list takes it: letters, digits, hyphens and dots, with at least one dot. */
const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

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
  const words = raw === '' ? [...DEFAULT_REDIRECT_HOSTS] : raw.split(',').map((w) => w.trim().toLowerCase()).filter((w) => w !== '');
  if (words.length === 0) throw new Error('MCP_REDIRECT_HOSTS names host names separated by commas, such as claude.ai,claude.com; or leave it unset');
  const redirectHosts: string[] = [];
  let anyHost = false;
  let loopback = false;
  for (const word of words) {
    if (word === '*') anyHost = true;
    else if (word === 'loopback') loopback = true;
    else if (HOST_NAME.test(word)) {
      if (!redirectHosts.includes(word)) redirectHosts.push(word);
    } else {
      throw new Error(`MCP_REDIRECT_HOSTS names host names separated by commas (such as claude.ai), "loopback" or "*"; "${word}" is none of them`);
    }
  }
  return { issuer: origin.origin, resource: `${origin.origin}${MCP_PATH}`, redirectHosts, anyHost, loopback };
}

/**
 * Whether an app may send a person back to `uri`: on this machine (http or https, any port) only with
 * `loopback`; elsewhere https only, with no port of its own and no user name, on a listed host or
 * any host with `*`.
 */
export function redirectHostAllowed(settings: McpSettings, uri: URL): boolean {
  if (uri.username !== '' || uri.password !== '') return false;
  if (isLoopbackHost(uri.hostname)) return settings.loopback && (uri.protocol === 'http:' || uri.protocol === 'https:');
  if (uri.protocol !== 'https:' || uri.port !== '') return false;
  return settings.anyHost || settings.redirectHosts.includes(uri.hostname.toLowerCase());
}
