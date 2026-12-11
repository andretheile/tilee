// workspace-template/bin/board check: what a tile's author is told of a code host's address that
// the hub does not serve: no exact version, or put together while the page runs. Without a hub,
// these are file checks. And the warning of a script from anywhere else, which an address of a code
// host never gets, quoted or not.

import fs from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { TEMPLATE_DIR, cleanupTmp, runBoard, tmpDir, write } from './helpers.ts';

afterAll(cleanupTmp);

async function checked(html: string, about: RegExp = /code host/): Promise<string[]> {
  const ws = tmpDir('libraries-');
  fs.cpSync(TEMPLATE_DIR, ws, { recursive: true });
  write(ws, 'widgets/chart/widget.json', JSON.stringify({ version: 1, title: 'Chart' }));
  write(ws, 'widgets/chart/index.html', html);
  const out = await runBoard(ws, ['check'], { BOARD_HUB_URL: 'http://127.0.0.1:9' });
  return out.stdout.split('\n').filter((l) => l.includes('widgets/chart/index.html') && about.test(l));
}

const VERSION = 'names a script at a code host without an exact version (chart.js@4.4.1); the hub fetches and serves only exact versions';
const BUILT = "puts a code host's address together while the page runs";
const ELSEWHERE = /loads a script from somewhere other than/;

describe('bin/board check and a script of a code host', () => {
  it('says nothing of an address with an exact version, written out whole', async () => {
    expect(
      await checked(
        '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>\n<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>\n<script type="module">import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm";</script>',
      ),
    ).toEqual([]);
  });

  it('warns of an address without an exact version', async () => {
    for (const address of ['https://cdn.jsdelivr.net/npm/chart.js', 'https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js', 'https://cdn.jsdelivr.net/gh/user/repo/x.js', 'https://cdnjs.cloudflare.com/ajax/libs/x/latest/x.js']) {
      const lines = await checked(`<script src="${address}"></script>`);
      expect(lines.length, address).toBe(1);
      expect(lines[0], address).toContain(VERSION);
    }
  });

  it('warns of an address put together while the page runs', async () => {
    for (const code of ['const u = "https://" + "cdn.jsdelivr.net/npm/x@1.0.0/x.js";', 'const u = `https://cdn.jsdelivr.net/npm/${name}@1.0.0/x.js`;']) {
      const lines = await checked(`<script>${code}</script>`);
      expect(lines.length, code).toBe(1);
      expect(lines[0], code).toContain(BUILT);
    }
  });

  it('says nothing of a script from either host, quoted or not, with spaces around =, in any case; warns of one from anywhere else', async () => {
    const valid = [
      '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>',
      "<script src='https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js'></script>",
      '<script src=https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js></script>',
      '<script defer src = "https://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js"></script>',
      '<script type="module" src="HTTPS://CDN.JSDELIVR.NET/npm/lit@3.1.0/index.js"></script>',
    ];
    expect(await checked(valid.join('\n'), ELSEWHERE)).toEqual([]);
    for (const tag of [
      '<script src="https://unpkg.com/chart.js@4.4.1/dist/chart.umd.js"></script>',
      '<script src="./chart.js"></script>',
      '<script src = "https://cdn.jsdelivr.net.example/npm/x@1.0.0/x.js"></script>',
      '<script src="http://cdn.jsdelivr.net/npm/x@1.0.0/x.js"></script>',
    ]) {
      expect((await checked(tag, ELSEWHERE)).length, tag).toBe(1);
    }
  });
});
