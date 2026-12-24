// The board the looks are drawn with: starters of the gallery and tiles of its shared copy with their
// examples, two folders, a tile folded to its bar, and something in Today. Every name is made up.

import fs from 'node:fs';
import path from 'node:path';
import { renderStarter, starterExample, starterWidgetJson } from '../../gallery/render.mjs';
import type { ThemeFile } from '../../shell/src/shared/types.ts';
import type { Files } from '../support/fake-runner.ts';
import { ROOT } from '../support/hub.ts';

export type Lang = 'en' | 'de';

const STARTERS = ['weather', 'todo', 'birthdays', 'budget', 'habits', 'countdown', 'shopping', 'meters', 'vocab', 'contracts', 'warranties', 'papers', 'chores', 'who-does-what', 'owes'];
const SHARED = ['packing-list', 'reading-list'];

const at = (widget: string, x: number, y: number, w: number, h: number) => ({ widget, x, y, w, h });

function pinned(de: boolean) {
  return [
    at('weather', 0, 0, 6, 3),
    at('todo', 6, 0, 3, 3),
    at('birthdays', 9, 0, 3, 3),
    at('budget', 0, 3, 3, 3),
    at('habits', 3, 3, 3, 3),
    at('countdown', 6, 3, 3, 3),
    at('shopping', 9, 3, 3, 3),
    at('meters', 0, 6, 6, 3),
    { folder: 'paperwork', groupTitle: de ? 'Papierkram' : 'Paperwork', x: 6, y: 6, w: 3, h: 3, subTiles: [at('contracts', 0, 0, 3, 3), at('warranties', 3, 0, 3, 3), at('papers', 6, 0, 3, 3)] },
    { folder: 'family', groupTitle: de ? 'Familie' : 'Family', cover: 'chores', x: 9, y: 6, w: 3, h: 3, subTiles: [at('chores', 0, 0, 3, 3), at('who-does-what', 3, 0, 3, 3), at('owes', 6, 0, 3, 3)] },
    at('packing-list', 0, 9, 3, 3),
    at('reading-list', 3, 9, 3, 3),
    { ...at('vocab', 6, 9, 3, 2), collapsed: true },
  ];
}

/** The board's files, and what its tiles hold. */
export function sampleBoard(lang: Lang, theme: ThemeFile): { files: Files; data: Record<string, unknown> } {
  const de = lang === 'de';
  const today = new Date().toLocaleDateString('en-CA');
  const files: Files = {
    'board.json': JSON.stringify({ version: 1, title: de ? 'Zuhause' : 'Our home', pinned: pinned(de) }),
    'theme.json': JSON.stringify(theme),
  };
  const data: Record<string, unknown> = {};
  for (const name of STARTERS) {
    files[`widgets/${name}/index.html`] = renderStarter(name, lang);
    files[`widgets/${name}/widget.json`] = JSON.stringify(starterWidgetJson(name));
    data[name] = starterExample(name, lang, { today });
  }
  for (const name of SHARED) {
    const from = path.join(ROOT, 'gallery', 'shared', 'tiles', name);
    for (const file of ['index.html', 'widget.json']) files[`widgets/${name}/${file}`] = fs.readFileSync(path.join(from, file), 'utf8');
    data[name] = JSON.parse(fs.readFileSync(path.join(from, 'example.json'), 'utf8'));
  }
  return { files, data };
}
