// What a drawn page is measured for: the contrast of every text against the colour behind it, and on
// a phone the size of everything to press. It reads what the browser computed, so it is right for a
// text on a solid colour and says nothing of one over a picture or a gradient.

import type { Page } from '@playwright/test';

/** The least a look keeps for text (DESIGN.md), and for what a finger presses. */
const CONTRAST = 7;
const TOUCH = 44;

export interface Measured {
  /** How many texts were read. */
  texts: number;
  /** Texts under 7:1, as "where: words" with their ratio. */
  low: Record<string, number>;
  /** Things to press under 44 px, with their size. */
  small: Record<string, string>;
  /** How far the page runs out of the window sideways, in pixels. */
  sideways: number;
}

/** Runs in one document. `under` is the colour behind a tile's frame, null on the page itself; `touch` whether sizes count. */
function measureDocument({ under, touch, contrast, size }: { under: string | null; touch: boolean; contrast: number; size: number }): Omit<Measured, 'sideways'> {
  type Colour = [number, number, number, number];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext('2d', { willReadFrequently: true })!;
  /** Any CSS colour as red, green, blue and alpha: the canvas reads them all. */
  const colour = (css: string): Colour => {
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = '#000';
    pen.fillStyle = css;
    pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
    return [r!, g!, b!, a! / 255];
  };
  const over = (top: Colour, below: Colour): Colour =>
    top[3] >= 1 ? top : [0, 1, 2].map((i) => top[i]! * top[3] + below[i]! * (1 - top[3])).concat(1) as Colour;
  const light = (c: Colour) => {
    const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const ratio = (a: Colour, b: Colour) => {
    const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
    return (high! + 0.05) / (low! + 0.05);
  };
  /** The colour behind an element: its own and its parents' down to the first solid one; null where none is. */
  const ground = (element: Element): Colour | null => {
    const layers: Colour[] = [];
    let solid = under ? colour(under) : null;
    for (let e: Element | null = element; e; e = e.parentElement) {
      const c = colour(getComputedStyle(e).backgroundColor);
      if (c[3] >= 1) {
        solid = c;
        break;
      }
      if (c[3] > 0) layers.push(c);
    }
    return solid && layers.reduceRight((below, layer) => over(layer, below), solid);
  };
  const shown = (element: Element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const words = (text: string | null) => (text ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);

  let texts = 0;
  const low: Record<string, number> = {};
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const parent = node.parentElement!;
    if (!node.textContent!.trim() || parent.closest('script, style, .sr-only, [aria-hidden="true"], :disabled') || !shown(parent)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    const behind = box.width < 2 || box.height < 2 ? null : ground(parent);
    if (!behind) continue;
    const style = getComputedStyle(parent);
    let opacity = 1;
    for (let e: Element | null = parent; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
    const ink = colour(parent instanceof SVGElement ? style.fill : style.color);
    const seen = ratio(over([ink[0], ink[1], ink[2], ink[3] * opacity], behind), behind);
    texts += 1;
    if (seen < contrast - 0.005) low[words(node.textContent)] = Math.round(seen * 100) / 100;
  }

  const small: Record<string, string> = {};
  if (touch) {
    for (const element of document.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"]')) {
      if (!shown(element) || element.closest('[inert]')) continue;
      // In a tile only the SDK's own parts are the look's; the rest is the tile's.
      if (under !== null && !element.matches('[class^="t-"], [class*=" t-"]')) continue;
      // A label's input is pressed anywhere on the label; a small button may reach further with an ::after.
      const box = (element.closest('label') ?? element).getBoundingClientRect();
      const reach = getComputedStyle(element, '::after');
      const reaches = reach.content !== 'none' && reach.position === 'absolute';
      const width = Math.max(box.width, reaches ? parseFloat(reach.width) || 0 : 0);
      const height = Math.max(box.height, reaches ? parseFloat(reach.height) || 0 : 0);
      if (box.width < 2 || (width >= size - 0.5 && height >= size - 0.5)) continue;
      small[words(element.getAttribute('aria-label') || element.textContent) || element.tagName] = `${Math.round(width)} by ${Math.round(height)}`;
    }
  }
  return { texts, low, small };
}

/** The page and the frames of its tiles together. */
export async function measure(page: Page, touch: boolean): Promise<Measured> {
  const all: Measured = {
    texts: 0,
    low: {},
    small: {},
    sideways: await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  };
  for (const frame of page.frames()) {
    let where = '';
    let under: string | null = null;
    if (frame !== page.mainFrame()) {
      const element = await frame.frameElement().catch(() => null);
      if (!element) continue;
      [where, under] = await element.evaluate((node): [string, string | null] => {
        const iframe = node as Element;
        const name = `${iframe.getAttribute('title') ?? 'frame'}: `;
        for (let e: Element | null = iframe; e; e = e.parentElement) {
          const colour = getComputedStyle(e).backgroundColor;
          if (!/^rgba\(.*, 0\)$|^transparent$/.test(colour)) return [name, colour];
        }
        return [name, null];
      });
    }
    const one = await frame.evaluate(measureDocument, { under, touch, contrast: CONTRAST, size: TOUCH }).catch(() => null);
    if (!one) continue;
    all.texts += one.texts;
    for (const [text, ratio] of Object.entries(one.low)) all.low[where + text] = ratio;
    for (const [name, size] of Object.entries(one.small)) all.small[where + name] = size;
  }
  return all;
}
