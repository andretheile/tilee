// The libraries of a tile in a browser that reaches Tilee alone: a script, one with an integrity value, and a
// module that names another each work, as the server has them from the hosts of code; an address that a script
// puts together while it runs is refused by the tile's policy. What the server fetches, keeps and gives is
// e2e/api/boards/tile-libraries*.test.ts.

import { createHash } from 'node:crypto';
import { at, CHART, codeHosts, MODULE, PART, THREE } from '../api/support/code-hosts.ts';
import type { GalleryStandIn } from '../api/support/gallery-stand-in.ts';
import { startServerHub } from '../support/hub.ts';
import { boardFiles, expect, frame, test as base } from '../support/server.ts';

const test = base.extend<object, { hosts: GalleryStandIn }>({
  hosts: [
    async ({}, use) => {
      const hosts = await codeHosts();
      await use(hosts);
      await hosts.close();
    },
    { scope: 'worker' },
  ],
  server: [
    async ({ hosts }, use) => {
      const { hub, stop } = await startServerHub({}, { trial: { reach: hosts.reach } });
      await use(hub);
      await stop();
    },
    { scope: 'worker' },
  ],
});

/** The tile's page writes down what each of its scripts gave it. */
const page = (integrity: string) => `<!doctype html><html><head><meta charset="utf-8">
<script src="${at(CHART)}"></script>
<script src="${at(THREE)}" integrity="${integrity}" crossorigin="anonymous"></script>
</head><body><p id="classic">-</p><p id="hashed">-</p><p id="module">-</p><p id="built">-</p>
<script>
const says = (id, text) => { document.getElementById(id).textContent = text; };
says('classic', window.Chart ? window.Chart.ok : 'missing');
says('hashed', window.THREE ? window.THREE.ok : 'missing');
const built = document.createElement('script');
built.src = 'https://' + 'cdn.jsdelivr.net/npm/other@1.0.0/x.js';
built.onerror = () => says('built', 'refused');
built.onload = () => says('built', 'loaded');
document.head.append(built);
</script>
<script type="module">
import { d3 } from '${at(MODULE)}';
document.getElementById('module').textContent = d3.ok;
</script>
</body></html>`;

test('the scripts that a tile names work, and the browser asks no host of code for them', async ({ world, hosts }) => {
  const integrity = `sha384-${createHash('sha384').update(String(hosts.answers.get(THREE))).digest('base64')}`;
  const { page: board } = await world.user('libby', { files: () => ({ ...boardFiles(1), 'widgets/echo/index.html': page(integrity) }) });
  const outside: string[] = [];
  await board.context().route(/^https:/, (route) => {
    outside.push(route.request().url());
    return route.abort();
  });
  await board.goto('/');
  const tile = frame(board, 'echo');
  await expect(tile.locator('#module')).toHaveText('module and its part');
  await expect(tile.locator('#classic')).toHaveText('classic');
  await expect(tile.locator('#hashed')).toHaveText('hashed');
  await expect(tile.locator('#built')).toHaveText('refused');
  expect(outside).toEqual([]);
  expect(hosts.requests.map((request) => request.path).sort()).toEqual([CHART, THREE, MODULE, PART].sort());
});
