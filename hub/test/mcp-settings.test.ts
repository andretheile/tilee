// The settings of apps with access (mcp-settings.ts): MCP and MCP_REDIRECT_HOSTS, where an app's
// sign-in may send a person back, and which PUBLIC_ORIGIN the hub refuses to start with.

import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { DEFAULT_REDIRECT_HOSTS, MCP_PATH, parseMcpSettings, redirectHostAllowed } from '../src/mcp-settings.ts';

const ORIGIN = 'https://board.example.org';
const allowed = (hosts: string | undefined, uri: string) => redirectHostAllowed(parseMcpSettings(true, hosts, ORIGIN)!, new URL(uri));

describe('MCP and MCP_REDIRECT_HOSTS', () => {
  it('are off unless switched on, and the list is read only then', () => {
    expect(parseMcpSettings(false, undefined, ORIGIN)).toBeNull();
    // A word that would stop the hub does nothing while MCP is off.
    expect(parseMcpSettings(false, 'not a host', 'http://192.168.1.5')).toBeNull();
  });

  it('default to the three hosts Claude and ChatGPT return to, with the origin as issuer and /api/mcp as resource', () => {
    expect(DEFAULT_REDIRECT_HOSTS).toEqual(['claude.ai', 'claude.com', 'chatgpt.com']);
    expect(parseMcpSettings(true, undefined, ORIGIN)).toEqual({
      issuer: ORIGIN,
      resource: `${ORIGIN}${MCP_PATH}`,
      redirectHosts: DEFAULT_REDIRECT_HOSTS.map((host) => ({ host, path: null })),
      anyHost: false,
      loopback: false,
    });
    // An empty setting is the same as none.
    expect(parseMcpSettings(true, '  ', ORIGIN)).toEqual(parseMcpSettings(true, undefined, ORIGIN));
    expect(MCP_PATH).toBe('/api/mcp');
  });

  it('take a list of their own, with `loopback` and `*`, in any case and with spaces', () => {
    expect(parseMcpSettings(true, ' Claude.AI , loopback,claude.ai ', ORIGIN)).toMatchObject({ redirectHosts: [{ host: 'claude.ai', path: null }], loopback: true, anyHost: false });
    expect(parseMcpSettings(true, '*', ORIGIN)).toMatchObject({ redirectHosts: [], loopback: false, anyHost: true });
    // A host with a path: the host in lower case, the path as written, without a slash at its end.
    expect(parseMcpSettings(true, 'OAuth-Redirect.googleusercontent.com/r/My-Project/, claude.ai/, oauth-redirect.googleusercontent.com/r/My-Project', ORIGIN)).toMatchObject({
      redirectHosts: [
        { host: 'oauth-redirect.googleusercontent.com', path: '/r/My-Project' },
        { host: 'claude.ai', path: null },
      ],
    });
    for (const bad of ['https://claude.ai', 'claude.ai:443', 'claude.ai:443/x', 'localhost', 'localhost/x', '*.claude.ai', ',', 'exa mple.org', 'claude.ai/a//b', 'claude.ai/a/../b', 'claude.ai/./a', 'claude.ai/a%2fb', 'claude.ai/a?b', 'claude.ai/a#b', 'claude.ai/a b']) {
      expect(() => parseMcpSettings(true, bad, ORIGIN), bad).toThrow(/MCP_REDIRECT_HOSTS/);
    }
  });

  it('refuse plain http but on this machine, which is for trying it', () => {
    for (const origin of ['http://board.example.org', 'http://192.168.1.5:4400', 'http://10.0.0.1']) {
      expect(() => parseMcpSettings(true, undefined, origin), origin).toThrow(/MCP=on needs PUBLIC_ORIGIN on https/);
    }
    for (const origin of ['http://localhost:4400', 'http://127.0.0.1:4400', 'http://[::1]:4400']) {
      expect(parseMcpSettings(true, undefined, origin)?.resource, origin).toBe(`${origin}/api/mcp`);
    }
  });

  it('match a return address exactly: https, a listed host, no port or user name of its own', () => {
    expect(allowed(undefined, 'https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(allowed(undefined, 'https://CLAUDE.ai/api/mcp/auth_callback')).toBe(true);
    expect(allowed(undefined, 'https://chatgpt.com/connector_platform_oauth_redirect')).toBe(true);
    // Google's relay host passes a code on to whichever project the path names: not by default.
    expect(allowed(undefined, 'https://oauth-redirect.googleusercontent.com/r/abc')).toBe(false);
    // Not a subdomain, not a look-alike, not plain http, not another port, not a user name in front.
    expect(allowed(undefined, 'https://evil.claude.ai/cb')).toBe(false);
    expect(allowed(undefined, 'https://claude.ai.evil.example/cb')).toBe(false);
    expect(allowed(undefined, 'http://claude.ai/cb')).toBe(false);
    expect(allowed(undefined, 'https://claude.ai:8443/cb')).toBe(false);
    expect(allowed(undefined, 'https://user@claude.ai/cb')).toBe(false);
    expect(allowed(undefined, 'https://evil.example/cb')).toBe(false);
    // Another scheme is never a return address.
    expect(allowed('*', 'javascript://claude.ai/x')).toBe(false);
  });

  it('with a path in an entry, allow that path and what lies below it, in whole segments, as the URL parser reads it', () => {
    const google = 'oauth-redirect.googleusercontent.com/r/my-project';
    const at = (uri: string) => allowed(google, uri);
    expect(at('https://oauth-redirect.googleusercontent.com/r/my-project')).toBe(true);
    expect(at('https://OAUTH-REDIRECT.googleusercontent.com/r/my-project/')).toBe(true);
    expect(at('https://oauth-redirect.googleusercontent.com/r/my-project/callback')).toBe(true);
    expect(at('https://oauth-redirect.googleusercontent.com/r/my-project?x=1')).toBe(true);
    // A sibling that only starts alike, another project, the host alone, the path in another case.
    expect(at('https://oauth-redirect.googleusercontent.com/r/my-project-2')).toBe(false);
    expect(at('https://oauth-redirect.googleusercontent.com/r/my-projectx/cb')).toBe(false);
    expect(at('https://oauth-redirect.googleusercontent.com/r/someone-elses-project')).toBe(false);
    expect(at('https://oauth-redirect.googleusercontent.com/')).toBe(false);
    expect(at('https://oauth-redirect.googleusercontent.com/r')).toBe(false);
    expect(at('https://oauth-redirect.googleusercontent.com/R/my-project')).toBe(false);
    // Dot segments, plain or encoded, and a backslash do not step out; an encoded slash or dot below is refused.
    for (const out of ['/r/my-project/../other', '/r/my-project/%2e%2e/other', '/r/my-project/.%2E/other', '/r/my-project\\..\\other', '/r/my-project/./../../a/other']) {
      expect(at(`https://oauth-redirect.googleusercontent.com${out}`), out).toBe(false);
    }
    for (const encoded of ['/r/my-project/%2e%2e%2fother', '/r/my-project/x%2F..%2F..%2Fother', '/r/my-project/%5c..', '/r/my-project%2f..%2fother']) {
      expect(at(`https://oauth-redirect.googleusercontent.com${encoded}`), encoded).toBe(false);
    }
    expect(at('https://oauth-redirect.googleusercontent.com/r/my-project/./cb')).toBe(true);
    // The rest holds as for a host: https, no port, no user name; and another host is not let in.
    expect(at('http://oauth-redirect.googleusercontent.com/r/my-project')).toBe(false);
    expect(at('https://oauth-redirect.googleusercontent.com:8443/r/my-project')).toBe(false);
    expect(at('https://u@oauth-redirect.googleusercontent.com/r/my-project')).toBe(false);
    expect(at('https://claude.ai/r/my-project')).toBe(false);
    // A host listed alone as well admits any path on it.
    expect(allowed(`${google},oauth-redirect.googleusercontent.com`, 'https://oauth-redirect.googleusercontent.com/r/other')).toBe(true);
  });

  it('let apps on the person\'s own computer return only with `loopback`, on any port', () => {
    expect(allowed(undefined, 'http://localhost:33418/callback')).toBe(false);
    expect(allowed(undefined, 'http://127.0.0.1:5000/cb')).toBe(false);
    for (const uri of ['http://localhost:33418/callback', 'http://127.0.0.1:5000/cb', 'http://[::1]:7000/cb', 'https://localhost/cb']) {
      expect(allowed('loopback', uri), uri).toBe(true);
    }
    // `loopback` alone lets in no host on the internet; `*` lets in no loopback address.
    expect(allowed('loopback', 'https://claude.ai/cb')).toBe(false);
    expect(allowed('*', 'http://localhost:33418/callback')).toBe(false);
    expect(allowed('*', 'https://any.example/cb')).toBe(true);
    expect(allowed('*', 'http://any.example/cb')).toBe(false);
  });

  it('reach the hub\'s config in server mode only', () => {
    expect(loadConfig({ MODE: 'server' }, []).mcp).toBeNull();
    expect(loadConfig({ MODE: 'server', MCP: 'off' }, []).mcp).toBeNull();
    expect(loadConfig({ MODE: 'local', MCP: 'on' }, []).mcp).toBeNull();
    expect(loadConfig({ MODE: 'server', MCP: 'on', MCP_REDIRECT_HOSTS: 'claude.ai,loopback' }, []).mcp).toEqual({
      issuer: 'http://localhost:4400',
      resource: 'http://localhost:4400/api/mcp',
      redirectHosts: [{ host: 'claude.ai', path: null }],
      anyHost: false,
      loopback: true,
    });
    expect(() => loadConfig({ MODE: 'server', MCP: 'on', PUBLIC_ORIGIN: 'http://board.example.org' }, [])).toThrow(/MCP=on needs PUBLIC_ORIGIN on https/);
    expect(() => loadConfig({ MODE: 'server', MCP: 'maybe' }, [])).toThrow(/MCP must be "on" or "off"/);
  });
});
