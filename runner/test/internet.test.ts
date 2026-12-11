// How much internet a run has: what the runner takes from the hub, the level each CLI gives for the
// one asked, and that it is never more open than asked. That each CLI's switches then do what its
// level says is in separation.test.ts, with the stand-in CLIs.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../src/agents/index.ts';
import { removedTools } from '../src/agents/claude.ts';
import { INTERNET_LEVELS, giveInternet, internetOfTrigger, siteAllows, type InternetLevel } from '../src/internet.ts';
import { RUNNER_DIR } from './helpers.ts';

const rank = (l: InternetLevel) => INTERNET_LEVELS.indexOf(l);

describe('the level of a run', () => {
  it('no level, or one the runner does not know, is off; sites keeps only host names, at most 50', () => {
    expect(internetOfTrigger({})).toEqual({ level: 'off', sites: [] });
    expect(internetOfTrigger({ internet: 'everything' })).toEqual({ level: 'off', sites: [] });
    expect(internetOfTrigger({ internet: 'OPEN' })).toEqual({ level: 'off', sites: [] });
    expect(internetOfTrigger({ internet: 'search', sites: ['example.com'] })).toEqual({ level: 'search', sites: [] });
    expect(internetOfTrigger({ internet: 'sites', sites: ['Example.COM.', '*.wiki.example.org', 'https://x.com/', 'a b', 7, 'example.com'] })).toEqual({ level: 'sites', sites: ['example.com', '*.wiki.example.org'] });
    expect(internetOfTrigger({ internet: 'sites', sites: Array.from({ length: 60 }, (_, i) => `h${i}.example.com`) }).sites).toHaveLength(50);
    expect(internetOfTrigger({ internet: 'sites' })).toEqual({ level: 'sites', sites: [] });
  });

  it('a host covers its subdomains only when written with a leading *.', () => {
    expect(siteAllows(['example.com'], 'example.com')).toBe(true);
    expect(siteAllows(['example.com'], 'www.example.com')).toBe(false);
    expect(siteAllows(['*.example.com'], 'a.b.example.com')).toBe(true);
    expect(siteAllows(['*.example.com'], 'example.com')).toBe(true);
    expect(siteAllows(['*.example.com'], 'badexample.com')).toBe(false);
    expect(siteAllows(['example.com'], 'example.com.evil.org')).toBe(false);
    expect(siteAllows([], 'example.com')).toBe(false);
  });

  it('every adapter gives, for every level, one that is not more open, or none; never a level it did not list', () => {
    for (const adapter of Object.values(ADAPTERS)) {
      expect(adapter.internetLevels.length, adapter.name).toBeGreaterThan(0);
      expect([...adapter.internetLevels].sort((a, b) => rank(a) - rank(b)), adapter.name).toEqual([...adapter.internetLevels]);
      for (const asked of INTERNET_LEVELS) {
        const given = giveInternet(adapter, asked);
        if (!given) {
          expect(adapter.internetLevels.every((l) => rank(l) > rank(asked)), `${adapter.name} ${asked}`).toBe(true);
          continue;
        }
        expect(rank(given.given), `${adapter.name} ${asked}`).toBeLessThanOrEqual(rank(asked));
        expect(adapter.internetLevels).toContain(given.given);
        if (given.given === asked) expect(given.note).toBeUndefined();
        else expect(given.note?.length, `${adapter.name} ${asked}`).toBeLessThanOrEqual(200);
      }
    }
    // Codex's list of sites is documented for search results only, so `sites` gives `search`.
    expect(giveInternet(ADAPTERS.codex, 'sites')).toEqual({ asked: 'sites', given: 'search', note: 'Codex cannot limit pages to your sites; this run searches only.' });
    expect(giveInternet(ADAPTERS.codex, 'search')).toEqual({ asked: 'search', given: 'search' });
    expect(giveInternet(ADAPTERS.antigravity, 'sites')).toEqual({ asked: 'sites', given: 'search', note: 'Antigravity CLI cannot limit pages to your sites; this run searches only.' });
    expect(giveInternet(ADAPTERS.grok, 'sites')).toEqual({ asked: 'sites', given: 'search', note: 'Grok Build cannot limit pages to your sites; this run searches only.' });
    // A CLI that could give only `open` gives no stricter level at all.
    expect(giveInternet({ ...ADAPTERS.grok, internetLevels: ['open'] }, 'search')).toBeNull();
    expect(giveInternet(ADAPTERS.antigravity, 'off')).toEqual({ asked: 'off', given: 'off' });
  });

  it('Claude Code: each level removes the web tools above it, and the four others at every level', () => {
    expect(removedTools('off')).toEqual(['WebFetch', 'WebSearch', 'Monitor', 'RemoteTrigger', 'SendMessage', 'ShareOnboardingGuide']);
    expect(removedTools('search')).toEqual(['WebFetch', 'Monitor', 'RemoteTrigger', 'SendMessage', 'ShareOnboardingGuide']);
    for (const level of ['sites', 'open'] as const) expect(removedTools(level)).toEqual(['Monitor', 'RemoteTrigger', 'SendMessage', 'ShareOnboardingGuide']);
  });

  it('the hook takes only addresses of one plain shape: every known difference between URL parsers is refused or gives the host a browser goes to', () => {
    const hook = path.join(RUNNER_DIR, 'exec', 'board-webfetch');
    const decide = (url: unknown, sites = 'allowed.example,127.0.0.1') =>
      spawnSync('python3', ['-I', '-B', hook], { input: JSON.stringify({ tool_name: 'WebFetch', tool_input: { url } }), encoding: 'utf8', env: { PATH: '/usr/bin:/bin', BOARD_WEB_LEVEL: 'sites', BOARD_WEB_SITES: sites } }).stdout.includes('"deny"') ? 'deny' : 'allow';
    // Plain addresses: the host as a browser reads it.
    for (const url of ['https://allowed.example/', 'http://allowed.example', 'https://allowed.example:8443/a?b#c', 'HTTPS://ALLOWED.Example/x', 'https://allowed.example?q=1', 'https://allowed.example#top', 'https://allowed.example/@evil.example', 'http://127.0.0.1/']) {
      expect(decide(url), url).toBe('allow');
    }
    // Backslashes: a browser reads them as slashes (to evil.example), urlsplit does not.
    for (const url of ['http://evil.example\\@allowed.example/', 'https://allowed.example\\evil', 'https:\\\\allowed.example/', 'https://evil.example\\.allowed.example/']) expect(decide(url), url).toBe('deny');
    // A tab or a newline inside the scheme or the host (a browser drops them), and whitespace anywhere.
    for (const url of ['ht\ttps://allowed.example/', 'https://allo\nwed.example/', 'https://allowed.exa\rmple/', 'https://allowed.example\t/', 'https://allowed.example/a b', ' https://allowed.example/']) expect(decide(url), JSON.stringify(url)).toBe('deny');
    // No "//", or one too few: a browser still finds a host in them.
    for (const url of ['http:/allowed.example/', 'http:allowed.example/', 'https:///allowed.example/', '//allowed.example/', 'ftp://allowed.example/', 'javascript:alert(1)']) expect(decide(url), url).toBe('deny');
    // A user name or a password, one or several "@".
    for (const url of ['https://user@allowed.example/', 'https://user:pw@allowed.example/', 'https://allowed.example@evil.example/', 'https://a@b@allowed.example/', 'https://allowed.example:443@evil.example/']) expect(decide(url), url).toBe('deny');
    // A trailing dot, an empty label, a percent sign, brackets, an empty port, characters outside ASCII (a full-width dot).
    for (const url of ['https://allowed.example./', 'https://allowed..example/', 'https://allowed%2eexample/', 'https://[::1]/', 'https://allowed.example:/', 'https://allowed\u3002example/', 'https://allowed\uff0eexample/', 'https://xn--allowed.example\u00e9/']) expect(decide(url), url).toBe('deny');
    // An address literal in decimal, octal or hexadecimal form: refused unless on the list as written.
    for (const url of ['http://2130706433/', 'http://0177.0.0.1/', 'http://0x7f.0.0.1/', 'http://0x7f000001/', 'http://127.1/', 'http://127.0.0.1.allowed.example.0x7f/']) expect(decide(url), url).toBe('deny');
    expect(decide('http://0177.0.0.1/', '0177.0.0.1')).toBe('allow');
    expect(decide('http://10.0.0.1/', '*.0.0.1')).toBe('deny');
    // Anything that is no address at all.
    for (const url of [null, 7, '', 'x'.repeat(9000)]) expect(decide(url), String(url).slice(0, 20)).toBe('deny');
    // An international name only as punycode.
    expect(decide('https://xn--bcher-kva.example/', 'xn--bcher-kva.example')).toBe('allow');
  });

  it('the managed hook for WebFetch lets through only what the level allows, and refuses what it cannot read', () => {
    const hook = path.join(RUNNER_DIR, 'exec', 'board-webfetch');
    const ask = (level: string | null, sites: string, input: string) =>
      spawnSync('python3', ['-I', '-B', hook], { input, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ...(level === null ? {} : { BOARD_WEB_LEVEL: level }), BOARD_WEB_SITES: sites } }).stdout.includes('"deny"') ? 'deny' : 'allow';
    const url = (u: string) => JSON.stringify({ tool_name: 'WebFetch', tool_input: { url: u } });
    expect(ask('sites', 'example.com,*.wiki.org', url('https://example.com/a'))).toBe('allow');
    expect(ask('sites', 'example.com,*.wiki.org', url('https://en.wiki.org/x'))).toBe('allow');
    expect(ask('sites', 'example.com,*.wiki.org', url('https://www.example.com/'))).toBe('deny');
    expect(ask('sites', 'example.com', url('https://evil.org/?to=example.com'))).toBe('deny');
    expect(ask('sites', 'example.com', url('https://example.com.evil.org/'))).toBe('deny');
    expect(ask('sites', '', url('https://example.com/'))).toBe('deny');
    expect(ask('sites', 'example.com', 'not json')).toBe('deny');
    for (const level of ['off', 'search', 'OPEN', 'everything', '']) expect(ask(level, 'example.com', url('https://example.com/')), level).toBe('deny');
    expect(ask('open', '', url('https://evil.org/'))).toBe('allow'); // a builder run, or the level open
    // No level is no page: the runner sets one for every run.
    expect(ask(null, 'example.com', url('https://example.com/'))).toBe('deny');
  });
});
