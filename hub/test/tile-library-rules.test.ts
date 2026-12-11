// What a tile's page names at the two code hosts, the forms the hub fetches
// and serves, the page as a frame gets it, and what a kept script names in turn.

import { describe, expect, it } from 'vitest';
import { isMirrorPath, looseHost, mirrorPath, pageNames, replaceHosts, scanFetched, scriptParts, scriptSources, servedPaths } from '../src/tile-library-rules.ts';

const W = 'https://widgets.example';

describe('the forms of an address the hub fetches and serves', () => {
  it('takes a file of an exact version at either host, as the hosts document them', () => {
    for (const path of [
      '/npm/chart.js@4.4.1/dist/chart.umd.min.js',
      '/npm/chart.js@4.4.1',
      '/npm/d3@7.9.0/+esm',
      '/npm/d3-array@3.2.4/src/index.js/+esm',
      '/npm/@observablehq/plot@0.6.16/+esm',
      '/npm/three@0.160.0/build/three.module.js',
      '/npm/lit@3.1.0-next.1/index.mjs',
      '/gh/user/repo@1.2.3/dist/x.js',
      '/gh/user/repo@0123456789abcdef0123456789abcdef01234567/x.cjs',
      '/ajax/libs/three.js/r128/three.min.js',
      '/ajax/libs/Chart.js/4.4.1/chart.umd.min.js',
    ]) {
      expect(mirrorPath(path), path).toMatchObject({ ok: true, path });
    }
    expect(mirrorPath('/ajax/libs/Chart.js/4.4.1/chart.umd.min.js')).toMatchObject({ host: 'cdnjs' });
    expect(mirrorPath('/npm/d3@7.9.0/+esm')).toMatchObject({ host: 'jsdelivr' });
  });

  it('refuses a range, a tag, a branch, a folder, another kind of file, a form of neither host, a way out of the path', () => {
    const faults: [string, string][] = [
      ['/npm/chart.js', 'version'],
      ['/npm/chart.js@4', 'version'],
      ['/npm/chart.js@^4.4.1/dist/chart.js', 'version'],
      ['/npm/chart.js@latest/dist/chart.js', 'version'],
      ['/gh/user/repo@main/x.js', 'version'],
      ['/gh/user/repo/x.js', 'version'],
      ['/ajax/libs/x/latest/x.js', 'version'],
      ['/npm/chart.js@4.4.1/dist/', 'kind'],
      ['/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css', 'kind'],
      ['/npm/x@1.0.0/x.js.map', 'kind'],
      ['/npm/x@1.0.0/x.wasm', 'kind'],
      ['/npm/x@1.0.0/index.html', 'kind'],
      ['/ajax/libs/x/1.0.0/x.css', 'kind'],
      ['/combine/npm/a@1.0.0,npm/b@1.0.0', 'form'],
      ['/wp/plugin/x/1.0.0/x.js', 'form'],
      ['/w/alice/todo/', 'form'],
      ['/f/abc', 'form'],
    ];
    for (const [path, fault] of faults) expect(mirrorPath(path), path).toEqual({ ok: false, fault });
    for (const path of ['/npm/x@1.0.0/../../w/a/b.js', '/npm/x@1.0.0/%2e%2e/a.js', '/npm/x@1.0.0/.hidden.js', '/npm/x@1.0.0//a.js', `/npm/x@1.0.0/${'a/'.repeat(300)}a.js`]) {
      expect(mirrorPath(path).ok, path).toBe(false);
    }
  });

  it('lives under three paths of the tiles\' origin that nothing else there uses', () => {
    expect(['/npm/x', '/gh/x', '/ajax/libs/x'].every(isMirrorPath)).toBe(true);
    expect(['/w/x', '/s/x', '/p/x', '/v/x', '/l/x', '/a/x', '/f/x', '/probe/x', '/site/x', '/sites/x', '/ajax/x', '/npmx'].some(isMirrorPath)).toBe(false);
  });
});

describe('what a page names', () => {
  it('finds an address in an attribute, a module, a string, a style, a comment and plain text, written in any case, with any scheme the policy knows', () => {
    const page = [
      '<link rel="preconnect" href="https://cdn.jsdelivr.net">',
      '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js" integrity="sha384-abc" crossorigin="anonymous"></script>',
      '<script src=//cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js></script>',
      "<script type=module>import * as d3 from 'HTTPS://CDN.JSDELIVR.NET/npm/d3@7.9.0/+esm';</script>",
      '<!-- http://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js -->',
    ].join('\n');
    const names = pageNames(page);
    expect(names.cut).toBe(false);
    expect(names.addresses.map((a) => [a.host, a.path, a.fault ?? null])).toEqual([
      ['jsdelivr', '', null],
      ['jsdelivr', '/npm/chart.js@4.4.1/dist/chart.umd.min.js', null],
      ['cdnjs', '/ajax/libs/three.js/r128/three.min.js', null],
      ['jsdelivr', '/npm/d3@7.9.0/+esm', null],
      ['jsdelivr', '/npm/lodash@4.17.21/lodash.min.js', null],
    ]);
    expect(servedPaths(names)).toEqual(['/npm/chart.js@4.4.1/dist/chart.umd.min.js', '/ajax/libs/three.js/r128/three.min.js', '/npm/d3@7.9.0/+esm', '/npm/lodash@4.17.21/lodash.min.js']);
  });

  it('names no host where the name only looks like one, and says why it serves no faulty address', () => {
    const page = [
      'https://cdn.jsdelivr.net.example/npm/x@1.0.0/x.js',
      'https://cdn.jsdelivr.net:443/npm/x@1.0.0/x.js',
      'https://cdn.jsdelivr.net@evil.example/npm/x@1.0.0/x.js',
      'xhttps://cdn.jsdelivr.net/npm/x@1.0.0/x.js',
      'https://evil-cdn.jsdelivr.net/npm/x@1.0.0/x.js',
      'a//cdn.jsdelivr.net/npm/x@1.0.0/x.js',
    ].join('\n');
    expect(pageNames(page).addresses).toEqual([]);
    const faulty = pageNames(
      [
        '"https://cdn.jsdelivr.net/npm/chart.js"',
        '"https://cdn.jsdelivr.net/npm/x@1.0.0/x.js?v=2"',
        '"https://cdnjs.cloudflare.com/npm/x@1.0.0/x.js"',
        '`https://cdn.jsdelivr.net/npm/${name}@1.0.0/x.js`',
        '"https://cdn.jsdelivr.net/npm/x@1.0.0/x.css"',
      ].join('\n'),
    );
    expect(faulty.addresses.map((a) => a.fault)).toEqual(['version', 'query', 'form', 'built', 'kind']);
    expect(servedPaths(faulty)).toEqual([]);
  });

  it('is bounded: at most so many addresses and places looked at, each address once', () => {
    const many = Array.from({ length: 100 }, (_, i) => `"https://cdn.jsdelivr.net/npm/p${i}@1.0.0/x.js"`).join('\n');
    const names = pageNames(many, 64);
    expect(names.addresses.length).toBe(64);
    expect(names.cut).toBe(true);
    expect(pageNames('"https://cdn.jsdelivr.net/npm/a@1.0.0/a.js" '.repeat(2000)).addresses.length).toBe(1);
    expect(pageNames('"https://cdn.jsdelivr.net/npm/a@1.0.0/a.js" '.repeat(2000)).cut).toBe(true);
  });

  it('finds a host\'s name without // before it: an address the page puts together', () => {
    expect(looseHost('const u = "https://" + "cdn.jsdelivr.net/npm/x@1.0.0/x.js";')).toBe('cdn.jsdelivr.net');
    expect(looseHost('<script src="https://cdnjs.cloudflare.com/ajax/libs/x/1.0.0/x.js"></script>')).toBeNull();
    expect(looseHost('<p>no host here</p>')).toBeNull();
  });
});

describe('the page as a frame gets it', () => {
  it('puts the tiles\' origin in place of every host it names, and leaves every other byte as it was', () => {
    const page = '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js" integrity="sha384-abc"></script>\n<script>import("//cdnjs.cloudflare.com/ajax/libs/x/1.0.0/x.js"); const no = "https://cdn.jsdelivr.net.example/";</script>';
    const replaced = replaceHosts(page, W, 'hub');
    expect(replaced).toBe(
      `<script src="${W}/npm/chart.js@4.4.1/dist/chart.umd.min.js" integrity="sha384-abc"></script>\n<script>import("${W}/ajax/libs/x/1.0.0/x.js"); const no = "https://cdn.jsdelivr.net.example/";</script>`,
    );
    expect(replaceHosts(page, W, 'direct')).toBe(page);
    const plain = '<p>nothing of a host</p>';
    expect(replaceHosts(plain, W, 'hub')).toBe(plain);
  });

  it('the policy names the mirror\'s three paths, or with direct the two hosts', () => {
    expect(scriptSources(W, 'hub')).toBe(`${W}/npm/ ${W}/gh/ ${W}/ajax/libs/`);
    expect(scriptSources(W, 'direct')).toBe('https://cdn.jsdelivr.net https://cdnjs.cloudflare.com');
  });
});

describe('what a kept script names in turn', () => {
  it('takes the modules it imports at its host, resolved as a browser resolves them, and nothing else', () => {
    const text = [
      'import{a}from"/npm/d3-array@3.2.4/+esm";',
      "export * from '/npm/d3-axis@3.0.0/+esm';",
      "import './part.js';",
      'import("../lib/other.mjs");',
      "import x from 'https://evil.example/x.js';",
      "import y from '/npm/d3-color@3/+esm';",
      "import z from '//cdn.jsdelivr.net/npm/q@1.0.0/q.js';",
      "import w from '/w/alice/todo/';",
      "import v from '/npm/x@1.0.0/x.js?q';",
    ].join('\n');
    expect(scriptParts(text, '/npm/d3@7.9.0/dist/d3.js', 'jsdelivr')).toEqual(['/npm/d3-array@3.2.4/+esm', '/npm/d3-axis@3.0.0/+esm', '/npm/d3@7.9.0/dist/part.js', '/npm/d3@7.9.0/lib/other.mjs']);
    // A path of the other host is none of this one's.
    expect(scriptParts("import a from '/ajax/libs/x/1.0.0/x.js';", '/npm/d3@7.9.0/+esm', 'jsdelivr')).toEqual([]);
    // Never more than so many.
    const many = Array.from({ length: 300 }, (_, i) => `import"/npm/p${i}@1.0.0/+esm";`).join('');
    expect(scriptParts(many, '/npm/d3@7.9.0/+esm', 'jsdelivr').length).toBe(50);
    // And a scan says that there was more.
    const scanned = scanFetched({ bytes: new TextEncoder().encode(many), path: '/npm/d3@7.9.0/+esm', host: 'jsdelivr' });
    expect([scanned.parts.length, scanned.more]).toEqual([50, true]);
    expect(scanFetched({ bytes: new TextEncoder().encode('import"/npm/a@1.0.0/+esm";'), path: '/npm/b@1.0.0/+esm', host: 'jsdelivr' }).more).toBe(false);
  });

  it('hashes what was fetched', () => {
    const scan = scanFetched({ bytes: new TextEncoder().encode('import"/npm/a@1.0.0/+esm";'), path: '/npm/b@1.0.0/+esm', host: 'jsdelivr' });
    expect(scan.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(scan.parts).toEqual(['/npm/a@1.0.0/+esm']);
  });
});
