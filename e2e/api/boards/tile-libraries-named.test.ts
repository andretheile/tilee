// What of a tile's page names a script at a host of code, which addresses the server fetches there, and what
// the board says of a script that the tile goes without.

import { afterEach, describe, expect, it } from 'vitest';
import { at, CHART, MODULE, PART, THREE } from '../support/code-hosts.ts';
import { importing, numbered, pageWith, TileLibraries } from '../support/tile-libraries.ts';

let tiles: TileLibraries;
afterEach(() => tiles?.close());

describe('an address in a page', () => {
  it('is fetched when it names a script of an exact version, in every form that the hosts have', async () => {
    const paths = [
      '/npm/chart.js@4.4.1/dist/chart.umd.min.js',
      '/npm/chart.js@4.4.1',
      '/npm/d3@7.9.0/+esm',
      '/npm/d3-array@3.2.4/src/index.js/+esm',
      '/npm/@observablehq/plot@0.6.16/+esm',
      '/npm/lit@3.1.0-next.1/index.mjs',
      '/gh/user/repo@1.2.3/dist/x.js',
      '/gh/user/repo@0123456789abcdef0123456789abcdef01234567/x.cjs',
      '/ajax/libs/three.js/r128/three.min.js',
      '/ajax/libs/Chart.js/4.4.1/chart.umd.min.js',
    ];
    tiles = await TileLibraries.start(['alice']);
    tiles.have(paths);
    await tiles.stores('alice', pageWith(...paths));
    expect(tiles.requests.map(({ path, headers }) => `https://${headers.host}${path}`).sort()).toEqual(paths.map(at).sort());
    expect(await tiles.statuses(...paths)).toEqual(paths.map(() => 200));
    expect(await tiles.missing('alice')).toEqual([]);
  });

  it('is found wherever it stands, in any case, with any scheme or none, once', async () => {
    const lodash = '/npm/lodash@4.17.21/lodash.min.js';
    tiles = await TileLibraries.start(['alice']);
    tiles.have(lodash);
    await tiles.stores(
      'alice',
      [
        '<link rel="preconnect" href="https://cdn.jsdelivr.net">',
        `<script src="${at(CHART)}" integrity="sha384-abc" crossorigin="anonymous"></script>`,
        `<script src=//cdnjs.cloudflare.com${THREE}></script>`,
        `<script type=module>import * as d3 from 'HTTPS://CDN.JSDELIVR.NET${MODULE}';</script>`,
        `<!-- http://cdn.jsdelivr.net${lodash} -->`,
        `"${at(CHART)}" `.repeat(900),
      ].join('\n'),
    );
    expect(tiles.requests.map((request) => request.path).sort()).toEqual([CHART, THREE, MODULE, PART, lodash].sort());
    expect(await tiles.missing('alice')).toEqual([]);
  });

  it('is told, and not fetched, when the server does not give what it names', async () => {
    const wrong: [string, string, string][] = [
      ['/npm/chart.js', 'error', 'version'],
      ['/npm/chart.js@4', 'error', 'version'],
      ['/npm/chart.js@latest/dist/chart.js', 'error', 'version'],
      ['/gh/user/repo@main/x.js', 'error', 'version'],
      ['/gh/user/repo/x.js', 'error', 'version'],
      ['/ajax/libs/x/latest/x.js', 'error', 'version'],
      ['/npm/chart.js@4.4.1/dist/', 'warning', 'kind'],
      ['/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css', 'warning', 'kind'],
      ['/npm/x@1.0.0/x.js.map', 'warning', 'kind'],
      ['/npm/x@1.0.0/x.wasm', 'warning', 'kind'],
      ['/npm/x@1.0.0/index.html', 'warning', 'kind'],
      ['/ajax/libs/x/1.0.0/x.css', 'warning', 'kind'],
      ['/npm/x@1.0.0/../../w/a/b.js', 'warning', 'kind'],
      ['/npm/x@1.0.0/%2e%2e/a.js', 'warning', 'kind'],
      ['/npm/x@1.0.0/.hidden.js', 'warning', 'kind'],
      ['/combine/npm/a@1.0.0,npm/b@1.0.0', 'error', 'form'],
      ['/wp/plugin/x/1.0.0/x.js', 'error', 'form'],
      ['/w/alice/todo/', 'error', 'form'],
      [`/npm/x@1.0.0/${'a/'.repeat(300)}a.js`, 'error', 'form'],
      ['/npm/x@1.0.0/x.js?v=2', 'error', 'query'],
      ['/npm/${name}@1.0.0/x.js', 'error', 'built'],
    ];
    tiles = await TileLibraries.start(['alice']);
    // A tile's page is told at most ten.
    for (let first = 0; first < wrong.length; first += 10) {
      const some = wrong.slice(first, first + 10);
      await tiles.stores('alice', some.map(([path]) => `"${at(path)}"`).join('\n'));
      expect((await tiles.missing('alice')).map(({ level, code, reason }) => [level, code, reason])).toEqual(some.map(([, level, fault]) => [level, 'not_served', `library.fault.${fault}`]));
    }
    // A path of one host at the other is none of its forms.
    await tiles.stores('alice', '"https://cdnjs.cloudflare.com/npm/x@1.0.0/x.js"');
    expect((await tiles.missing('alice')).map(({ reason }) => reason)).toEqual(['library.fault.form']);
    expect(tiles.requests).toEqual([]);
  });

  it('is none where the name of a host is only a part of another', async () => {
    tiles = await TileLibraries.start(['alice']);
    await tiles.stores(
      'alice',
      ['https://cdn.jsdelivr.net.example', 'https://cdn.jsdelivr.net:443', 'https://cdn.jsdelivr.net@evil.example', 'xhttps://cdn.jsdelivr.net', 'https://evil-cdn.jsdelivr.net', 'a//cdn.jsdelivr.net'].map((start) => `${start}/npm/x@1.0.0/x.js`).join('\n'),
    );
    expect(tiles.requests).toEqual([]);
    expect((await tiles.missing('alice')).filter(({ code }) => code !== 'loose')).toEqual([]);
  });

  it('is one of 64 that a page may have, and of 128 of a board', async () => {
    const many = ['one', 'two', 'three'].map((name) => numbered(name, 70));
    tiles = await TileLibraries.start(['alice']);
    tiles.have(many.flat());
    await tiles.stores('alice', pageWith(...many[0]!));
    expect(tiles.requests).toHaveLength(64);
    await tiles.stores('alice', pageWith(...many[0]!), 'draft', { 'widgets/two/index.html': pageWith(...many[1]!), 'widgets/three/index.html': pageWith(...many[2]!) });
    expect(tiles.requests).toHaveLength(128);
  });
});

describe('a script in turn', () => {
  it('is what a module names at its host, as a browser would load it, and nothing else', async () => {
    const root = '/npm/d3@7.9.0/dist/d3.js';
    const parts = ['/npm/d3-array@3.2.4/+esm', '/npm/d3-axis@3.0.0/+esm', '/npm/d3@7.9.0/dist/part.js', '/npm/d3@7.9.0/lib/other.mjs'];
    tiles = await TileLibraries.start(['alice']);
    tiles.have(parts);
    tiles.have(
      root,
      [
        'import{a}from"/npm/d3-array@3.2.4/+esm";',
        "export * from '/npm/d3-axis@3.0.0/+esm';",
        "import './part.js';",
        'import("../lib/other.mjs");',
        "import x from 'https://evil.example/x.js';",
        "import y from '/npm/d3-color@3/+esm';",
        "import z from '//cdn.jsdelivr.net/npm/q@1.0.0/q.js';",
        "import w from '/w/alice/todo/';",
        "import v from '/npm/x@1.0.0/x.js?q';",
        `import u from '${THREE}';`,
      ].join('\n'),
    );
    await tiles.stores('alice', pageWith(root));
    expect(tiles.requests.map((request) => request.path).sort()).toEqual([root, ...parts].sort());
    expect(await tiles.missing('alice')).toEqual([]);
  });

  it('is one of 50 that are followed for a script; the board says when there are more', async () => {
    const root = '/npm/wide@1.0.0/index.js';
    const parts = numbered('wide', 60);
    tiles = await TileLibraries.start(['alice']);
    tiles.have(parts);
    tiles.have(root, importing(...parts));
    await tiles.stores('alice', pageWith(root));
    expect(tiles.requests).toHaveLength(51);
    expect(await tiles.missing('alice')).toEqual([
      { level: 'warning', code: 'parts_cut', message: `${at(root)} loads more scripts in turn than the hub follows for one script (50 at most), so the tile goes without the rest` },
    ]);
  });

  it('is counted once, however many name it: a library of 50 modules with the same 20 helpers is there whole', async () => {
    const base = '/npm/big@1.0.0';
    const [root, last] = [`${base}/index.js`, `${base}/last.js`];
    const [modules, helpers] = [numbered('big', 50), numbered('helper', 20)];
    tiles = await TileLibraries.start(['alice']);
    tiles.have(last);
    tiles.have(helpers, importing(last));
    tiles.have(modules, importing(...helpers));
    tiles.have(root, importing(...modules));
    await tiles.stores('alice', pageWith(root));
    expect(tiles.requests).toHaveLength(72);
    expect(await tiles.statuses(root, modules[49]!, helpers[19]!, last)).toEqual([200, 200, 200, 200]);
    expect(await tiles.missing('alice')).toEqual([]);
  });
});

describe('a script that could not be had', () => {
  it('is told with why, and tried again as soon as that may have passed', async () => {
    const [missing, elsewhere, refused, busy, large] = numbered('gone', 5) as [string, string, string, string, string];
    tiles = await TileLibraries.start(['alice']);
    tiles.have(elsewhere, (_, res) => res.writeHead(302, { location: at(CHART) }).end());
    tiles.have(refused, (_, res) => res.writeHead(403).end());
    tiles.have(busy, (_, res) => res.writeHead(503).end());
    tiles.have(large, 'x'.repeat(10 * 1024 * 1024 + 1));
    const all = [missing, elsewhere, refused, busy, large];
    await tiles.stores('alice', pageWith(...all));
    const whole = (path: string, why: string) => `${at(path)} could not be had from its code host, so the tile is shown without it: ${why}`;
    expect(await tiles.missing('alice')).toEqual([
      { level: 'error', code: 'not_had', reason: 'library.reason.missing', message: whole(missing, 'the code host has no such file') },
      { level: 'error', code: 'not_had', reason: 'library.reason.redirect', message: whole(elsewhere, 'the code host sent it elsewhere') },
      { level: 'error', code: 'not_had', reason: 'library.reason.status', message: whole(refused, 'the code host refused it') },
      { level: 'warning', code: 'not_had', reason: 'library.reason.unreachable', message: whole(busy, 'the code host could not be reached; the hub tries again later') },
      { level: 'error', code: 'not_had', reason: 'library.reason.too_large', message: whole(large, 'it is larger than 10 MB') },
    ]);
    expect(tiles.asked(CHART)).toBe(0);
    // The workspace hears it too, with the page that names them.
    const check = (await tiles.world.api('GET', '/api/check', { token: 'alice' })).body;
    expect([check.ok, new Set(check.problems.filter((p: { messageSaid?: { code: string } }) => p.messageSaid?.code === 'problem.library_not_had').map((p: { file: string }) => p.file))]).toEqual([false, new Set(['widgets/todo/index.html'])]);

    // In a quarter of an hour what may pass is tried again, in an hour what was not there yet, in a day the rest.
    tiles.have(all);
    const tried = async (ms: number) => {
      await tiles.world.pass(ms);
      await tiles.board('alice');
      return all.map((path) => tiles.asked(path));
    };
    expect(await tried(14 * 60_000)).toEqual([1, 1, 1, 1, 1]);
    expect(await tried(2 * 60_000)).toEqual([1, 1, 1, 2, 1]);
    expect(await tried(43 * 60_000)).toEqual([1, 1, 1, 2, 1]);
    expect(await tried(2 * 60_000)).toEqual([2, 1, 1, 2, 1]);
    expect(await tried(22 * 3_600_000)).toEqual([2, 1, 1, 2, 1]);
    expect(await tried(2 * 3_600_000)).toEqual([2, 2, 2, 2, 2]);
    expect(await tiles.missing('alice')).toEqual([]);
  }, 30_000);

  it('is told as a part of the one that loads it', async () => {
    tiles = await TileLibraries.start(['alice']);
    tiles.haveNoMore(PART);
    await tiles.stores('alice', pageWith(MODULE));
    expect(await tiles.missing('alice')).toEqual([
      { level: 'error', code: 'part_not_had', reason: 'library.reason.missing', message: `${PART}, which ${at(MODULE)} loads, could not be had from its code host: the code host has no such file` },
    ]);
  });

  it('is told of an address that a script puts together while it runs, which the policy refuses', async () => {
    tiles = await TileLibraries.start(['alice']);
    await tiles.stores('alice', '<!doctype html><script>const u = "https://" + "cdn.jsdelivr.net/npm/x@1.0.0/x.js";</script>');
    expect(await tiles.missing('alice')).toEqual([
      {
        level: 'warning',
        code: 'loose',
        message: "cdn.jsdelivr.net stands in the page without https:// before it: an address a script puts together while it runs is not given to the tile and is refused by its policy, so write each script's whole address in the page",
      },
    ]);
    expect(tiles.requests).toEqual([]);
  });
});
