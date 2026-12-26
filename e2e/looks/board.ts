// The board the looks are drawn with: starters of the gallery and tiles of its shared copy with their
// examples, two folders, a tile folded to its bar, and something in Today. Every name is made up. In own/
// are looks of a person's own (looks/<name>.json), each a file as the builder writes it.

import fs from 'node:fs';
import path from 'node:path';
import { starters } from '../../gallery/starters.mjs';
import type { ThemeFile, ThemeStyle } from '../../shell/src/shared/theme-file.ts';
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

const OWN = path.join(ROOT, 'e2e', 'looks', 'own');

/** The looks of a person's own to draw and to test with. */
export const ownLooks: readonly string[] = fs.readdirSync(OWN).map((file) => path.basename(file, '.json'));

/** What a gallery has of a look: its words, and what it is drawn from. */
interface Published {
  en: { title: string };
  de?: { title: string };
  look: { base: ThemeStyle };
}

/** One of them, or the look of a file somewhere, one's own or a gallery's: its name, its file on a board, and what it is laid over. */
export function ownLook(look: string): { name: string; files: Files; base: ThemeStyle } {
  const file = look.endsWith('.json') ? path.resolve(look) : path.join(OWN, `${look}.json`);
  const name = path.basename(file, '.json');
  const read = JSON.parse(fs.readFileSync(file, 'utf8')) as Published | { base: ThemeStyle };
  const own = 'look' in read ? { version: 1, title: read.en.title, ...(read.de ? { de: { title: read.de.title } } : {}), ...read.look } : read;
  return { name, files: { [`looks/${name}.json`]: `${JSON.stringify(own, null, 2)}\n` }, base: own.base };
}

/** The board's files, and what its tiles hold. */
export function sampleBoard(lang: Lang, theme: ThemeFile): { files: Files; data: Record<string, unknown> } {
  const de = lang === 'de';
  const files: Files = {
    'board.json': JSON.stringify({ version: 1, title: de ? 'Zuhause' : 'Our home', pinned: pinned(de) }),
    'theme.json': JSON.stringify(theme),
  };
  const data: Record<string, unknown> = {};
  const gallery = starters();
  for (const name of STARTERS) {
    const starter = gallery[name]!;
    for (const file of starter.files) files[`widgets/${name}/${file.path}`] = file.content;
    data[name] = starter.examples[lang];
  }
  for (const name of SHARED) {
    const from = path.join(ROOT, 'gallery', 'shared', 'tiles', name);
    for (const file of ['index.html', 'widget.json']) files[`widgets/${name}/${file}`] = fs.readFileSync(path.join(from, file), 'utf8');
    data[name] = JSON.parse(fs.readFileSync(path.join(from, 'example.json'), 'utf8'));
  }
  return { files, data };
}
