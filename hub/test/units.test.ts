import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { allowedHosts } from '../src/hosts.ts';
import { RateLimiter } from '../src/limiter.ts';
import { isTrustedProxy, normalizeAddress, parseTrustedProxies, resolveClientAddress } from '../src/proxies.ts';
import { RuntimeErrorLog } from '../src/runtime-errors.ts';
import { Sealer } from '../src/secrets.ts';
import { accentForeground, DEFAULT_THEME, resolveTheme, themeCssVariables } from '../src/shared/theme.ts';
import { idFor } from './helpers.ts';

describe('RuntimeErrorLog', () => {
  it('keeps errors for 10 minutes', () => {
    let now = Date.parse('2026-11-25T12:00:00Z');
    const log = new RuntimeErrorLog(() => now);
    log.add('local', { widget: 'a', message: 'one' });
    now += 9 * 60_000;
    log.add('local', { widget: 'b', message: 'two', stack: 's' });
    expect(log.list('local').map((e) => e.message)).toEqual(['one', 'two']);
    now += 2 * 60_000;
    expect(log.list('local')).toEqual([{ widget: 'b', message: 'two', stack: 's', at: '2026-11-25T12:09:00.000Z' }]);
    expect(log.list(idFor('someone-else'))).toEqual([]);
  });

  it('collapses repeats and caps each widget', () => {
    const log = new RuntimeErrorLog();
    for (let i = 0; i < 50; i++) log.add('local', { widget: 'loop', message: 'same' });
    expect(log.list('local')).toHaveLength(1);
    for (let i = 0; i < 50; i++) log.add('local', { widget: 'loop', message: `different ${i}` });
    expect(log.list('local')).toHaveLength(20);
    expect(log.list('local').at(-1)?.message).toBe('different 49');
  });
});

describe('RuntimeErrorLog and revisions', () => {
  it('drops errors of a widget whose revision changed', () => {
    const log = new RuntimeErrorLog();
    log.add('local', { widget: 'a', message: 'old' }, 'rev1');
    log.add('local', { widget: 'b', message: 'other' }, 'revB');
    expect(log.list('local', { a: 'rev1', b: 'revB' })).toHaveLength(2);
    expect(log.list('local', { a: 'rev2', b: 'revB' }).map((e) => e.message)).toEqual(['other']);
    // Once dropped, it stays dropped.
    expect(log.list('local').map((e) => e.message)).toEqual(['other']);
    log.dropWidget('local', 'b');
    expect(log.list('local')).toEqual([]);
  });

  it('never exposes the internal revision', () => {
    const log = new RuntimeErrorLog();
    expect(Object.keys(log.add('local', { widget: 'a', message: 'm' }, 'r')).sort()).toEqual(['at', 'message', 'stack', 'widget']);
    expect(Object.keys(log.list('local')[0] ?? {}).sort()).toEqual(['at', 'message', 'stack', 'widget']);
  });
});

describe('theme tokens', () => {
  it('resolves auto against the system preference', () => {
    const auto = { ...DEFAULT_THEME, mode: 'auto' as const };
    expect(resolveTheme(auto, false).mode).toBe('light');
    expect(resolveTheme(auto, true).mode).toBe('dark');
    expect(resolveTheme(DEFAULT_THEME, true).mode).toBe('light');
  });

  it('maps to the board\'s CSS variables', () => {
    const vars = themeCssVariables(resolveTheme({ ...DEFAULT_THEME, density: 'compact', radius: 6 }, false));
    expect(Object.keys(vars).sort()).toEqual(
      [
        '--board-accent',
        '--board-accent-fg',
        '--board-bg',
        '--board-border',
        '--board-danger',
        '--board-success',
        '--board-warning',
        '--board-fg',
        '--board-font',
        '--board-gap',
        '--board-muted',
        '--board-radius',
        '--board-surface',
        '--board-shadow',
        '--board-glow',
      ].sort(),
    );
    expect(vars['--board-radius']).toBe('6px');
    expect(vars['--board-gap']).toBe('10px');
  });

  it('picks a readable text colour for the accent', () => {
    expect(accentForeground('#4f7cff')).toBe('#ffffff');
    expect(accentForeground('#ffe066')).toBe('#111113');
  });
});

describe('loadConfig', () => {
  it('uses the defaults', () => {
    const config = loadConfig({}, []);
    expect(config.appName).toBe('Tilee');
    expect(config.host).toBe('127.0.0.1');
    expect(config.publicOrigin).toBe('http://localhost:4400');
    expect(config.widgetOrigin).toBe('http://localhost:4401');
    expect(config.dev).toBe(false);
  });

  it('reads the environment', () => {
    const config = loadConfig(
      { PORT: '5000', WIDGET_PORT: '5001', APP_NAME: 'Other', PUBLIC_ORIGIN: 'https://board.example/', WORKSPACE_DIR: '/tmp/ws' },
      ['--dev'],
    );
    expect(config.port).toBe(5000);
    expect(config.publicOrigin).toBe('https://board.example');
    expect(config.widgetOrigin).toBe('http://localhost:5001');
    expect(config.appName).toBe('Other');
    expect(config.workspaces.local).toBe('/tmp/ws');
    expect(config.dev).toBe(true);
  });

  it('binds to 127.0.0.1 unless HOST says otherwise', () => {
    expect(loadConfig({}, []).host).toBe('127.0.0.1');
    expect(loadConfig({ HOST: '0.0.0.0' }, []).host).toBe('0.0.0.0');
  });

  it('accepts its own addresses as Host, including a specific bind address', () => {
    expect([...allowedHosts('http://localhost:4400', 4400, '0.0.0.0')].sort()).toEqual(['127.0.0.1:4400', 'localhost:4400']);
    expect(allowedHosts('https://board.example', 4400, '10.0.0.5').has('10.0.0.5:4400')).toBe(true);
    expect(allowedHosts('https://board.example', 4400).has('board.example')).toBe(true);
  });

  it('refuses a widget origin equal to the shell origin', () => {
    expect(() => loadConfig({ WIDGET_ORIGIN: 'http://localhost:4400' }, [])).toThrow(/must differ/);
  });
});

describe('client addresses behind trusted proxies', () => {
  it('believe X-Forwarded-For only from a trusted proxy, read from the right past every trusted hop', () => {
    const proxies = parseTrustedProxies('10.0.0.0/8, 192.0.2.1, fd00::/8');
    // No proxy: the socket's address, whatever the header says.
    expect(resolveClientAddress([], '172.20.0.5', '198.51.100.1')).toBe('172.20.0.5');
    expect(resolveClientAddress(proxies, '172.20.0.5', '198.51.100.1')).toBe('172.20.0.5');
    expect(resolveClientAddress(proxies, undefined, '198.51.100.1')).toBe('unknown');
    // One trusted proxy: the address it appended.
    expect(resolveClientAddress(proxies, '10.1.2.3', '203.0.113.9, 198.51.100.1')).toBe('198.51.100.1');
    expect(resolveClientAddress(proxies, '::ffff:10.1.2.3', '198.51.100.1')).toBe('198.51.100.1');
    expect(resolveClientAddress(proxies, 'fd00::5', '2001:db8::1')).toBe('2001:db8::1');
    // A chain: past the trusted hops, to the first that is not one.
    expect(resolveClientAddress(proxies, '10.0.0.1', '203.0.113.9, 198.51.100.1, 192.0.2.1')).toBe('198.51.100.1');
    // A trusted proxy without the header: the proxy itself.
    expect(resolveClientAddress(proxies, '10.0.0.1', undefined)).toBe('10.0.0.1');
    // Mapped IPv4 addresses count as IPv4.
    expect(normalizeAddress('::FFFF:192.0.2.7')).toBe('192.0.2.7');
    expect(isTrustedProxy(proxies, '::ffff:192.0.2.1')).toBe(true);
    expect(isTrustedProxy(proxies, '192.0.2.2')).toBe(false);
    expect(isTrustedProxy(proxies, 'not an address')).toBe(false);
  });

  it('refuse entries that are not addresses or ranges', () => {
    expect(parseTrustedProxies('')).toEqual([]);
    expect(parseTrustedProxies(undefined)).toEqual([]);
    for (const bad of ['localhost', '10.0.0.0/', '10.0.0.0/x', '::1/200', '10.0.0.1, nope']) {
      expect(() => parseTrustedProxies(bad), bad).toThrow(/TRUSTED_PROXIES/);
    }
  });
});

describe('RateLimiter', () => {
  it('allows `limit` requests per window and key, and does not count refused ones', () => {
    let now = 0;
    const limiter = new RateLimiter(3, 60_000, () => now);
    expect([limiter.take('a'), limiter.take('a'), limiter.take('a'), limiter.take('a')]).toEqual([true, true, true, false]);
    expect(limiter.take('b')).toBe(true);
    // Hammering while refused does not push the window out.
    for (let i = 0; i < 100; i++) limiter.take('a');
    now = 60_001;
    expect(limiter.take('a')).toBe(true);
  });
});

describe('Sealer', () => {
  it('opens only what it sealed, for the same purpose, before it expires', () => {
    let now = Date.parse('2026-11-25T12:00:00Z');
    const sealer = new Sealer(Buffer.alloc(32, 3), () => now);
    const sealed = sealer.seal('shared', { o: idFor('alice'), w: 'todo', u: idFor('bob') });
    expect(sealed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain('alice');
    expect(sealer.open('shared', sealed)).toEqual({ o: idFor('alice'), w: 'todo', u: idFor('bob') });
    expect(sealer.open('public', sealed)).toBeNull();
    expect(new Sealer(Buffer.alloc(32, 4), () => now).open('shared', sealed)).toBeNull();
    expect(sealer.open('shared', `${sealed.slice(0, 20)}${sealed[20] === 'A' ? 'B' : 'A'}${sealed.slice(21)}`)).toBeNull();
    expect(sealer.open('shared', 'x'.repeat(100))).toBeNull();
    // Two seals of the same fields differ, so an address says nothing about another one.
    expect(sealer.seal('shared', { o: idFor('alice'), w: 'todo', u: idFor('bob') })).not.toBe(sealed);
    now += 12 * 3600_000 + 1000;
    expect(sealer.open('shared', sealed)).toBeNull();
  });
});
