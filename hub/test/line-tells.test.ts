// How the hub frames a tile's line for the phone (line-tells.ts), and what Telegram would make a link of. What goes when
// is asked from outside (e2e/api/day/phone.test.ts).

import { describe, expect, it } from 'vitest';
import { lineMessage, linksInTelegram } from '../src/line-tells.ts';

describe('a hostile tile', () => {
  it('frames every line itself: a title cannot close the quotes or break the line', () => {
    expect(lineMessage('en', { title: 'Bank" says\nurgent' }, 'Pay now')).toBe("Tile \"Bank' says urgent\": Pay now");
    expect(lineMessage('en', { title: 'Sourdough', owner: 'Bob Example' }, 'Fold')).toBe('Tile "Sourdough" of Bob Example: Fold');
    expect(lineMessage('de', { title: 'Sauerteig', owner: 'Bob' }, 'Falten')).toBe('Kachel „Sauerteig“ von Bob: Falten');
    expect(lineMessage('en', { title: 'x'.repeat(100) }, 'y')).toBe(`Tile "${'x'.repeat(59)}…": y`);
    for (const text of ['Fold at 15:49', 'z.B. 3.5 kg', 'and/or 1/2 cup', 'Rain from 15:00 #weather', 'Mo.–Fr. 10.12.2026']) expect(linksInTelegram(text), text).toBe(false);
  });

  it('cannot send an address, a @name or a /command', () => {
    for (const text of ['Confirm at evil.example/login', 'Go to https://x.test', 'Write to me@mail.test', 'Ask @somebot', '/unpair now', 'Open t.me/x', 'Call 10.0.0.1', 'See bank．com']) expect(linksInTelegram(text), text).toBe(true);
  });
});
