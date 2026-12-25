// Which files a site may have (rules/sites.ts): the runner sends no other, and the hub takes no other.

import { describe, expect, it } from 'vitest';
import { sitePathProblem } from '../../rules/sites.ts';

describe('the paths of a site', () => {
  it('are files of a kind a site may have, in plain folders, never a dot, the manifest or a climb', () => {
    const expected: Record<string, 'path' | 'dot' | 'kind' | null> = {
      'index.html': null, 'a/b/c.js': null, 'assets/x-Y1__BW9A.js': null, 'font.WOFF2': null, 'robots.txt': null, 'm.webmanifest': null, 'data/site.json': null,
      [`${'a/'.repeat(10)}x.js`]: null,
      'site.json': 'path', 'a//b.js': 'path', '/a.js': 'path', 'a b.js': 'path', 'a%20b.js': 'path', 'ü.js': 'path', [`${'a/'.repeat(11)}x.js`]: 'path',
      [`${'a'.repeat(101)}.js`]: 'path', 'a\\b.js': 'path',
      '.env': 'dot', 'a/.git/x.js': 'dot', '../x.js': 'dot',
      'x.exe': 'kind', x: 'kind', 'x.': 'kind', 'x.wasm': 'kind', 'x.tar.gz': 'kind',
    };
    for (const [p, problem] of Object.entries(expected)) expect(sitePathProblem(p), p).toBe(problem);
  });
});
