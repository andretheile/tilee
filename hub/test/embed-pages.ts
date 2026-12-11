// Pages for the tests of the preparation of a page for the index: odd ones that it must
// take without throwing or taking long (embed.test.ts), and the ordinary ones whose scripts its
// reading of a line is tried on (embed-text.test.ts): the gallery's starters in both languages, the
// template's widgets, the 42 widgets of hub/test/fixtures/embed-widgets and the hub's fixture workspace.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listStarters, loadStarter, renderStarter } from '../../gallery/render.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** Whatever an agent may write, up to 1 MB. */
export const ODD_PAGES: readonly string[] = [
  '',
  '<script>',
  '<style>',
  '<!--',
  '<<<>>>',
  '\u0000𐏿&#xD800;&#0;&#99999999;&bogus;',
  '<script>' + "'".repeat(100_000) + '</script>',
  '<script>' + '[1,'.repeat(200_000) + '</script>',
  '<p title="' + 'x'.repeat(300_000) + '">',
  'a'.repeat(1024 * 1024),
  ('<div>' + 'word '.repeat(50) + '</div>\n').repeat(4000),
  "<script>const s = '" + "\\'".repeat(50_000) + "';</script>",
  '<script>' + "x = { a: 'b', c: 1, d: [true, null, 'e'], ".repeat(5000) + '</script>',
];

export interface Page {
  name: string;
  manifest: unknown;
  html: string | null;
}

/** Every ordinary page in the repository: what the preparation is for. */
export function ordinaryPages(): Page[] {
  const pages: Page[] = [];
  for (const name of listStarters()) {
    const starter = loadStarter(name);
    for (const lang of ['en', 'de'] as const) pages.push({ name: `gallery/starters/${name} (${lang})`, manifest: starter.manifest[lang], html: renderStarter(name, lang, { starter }) });
  }
  for (const dir of ['workspace-template/widgets', 'hub/test/fixtures/embed-widgets', 'hub/test/fixtures/workspace/widgets']) {
    for (const name of fs.readdirSync(path.join(ROOT, dir)).sort()) {
      const folder = path.join(ROOT, dir, name);
      if (!fs.statSync(folder).isDirectory()) continue;
      let manifest: unknown = null;
      try {
        manifest = JSON.parse(fs.readFileSync(path.join(folder, 'widget.json'), 'utf8'));
      } catch {
        // A fixture that is broken on purpose: the name is its title.
      }
      const file = path.join(folder, 'index.html');
      pages.push({ name: `${dir}/${name}`, manifest, html: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null });
    }
  }
  return pages;
}
