// What a tile's page and its default size are told about its cover: warnings, never faults. At rest
// a tile is its cover (its lead figure or line, a few items, one kind of action), and what the
// person types into belongs in the opened tile (`t-detail`). The check reads the page as it is
// written, so a field the page makes while it runs is not seen. The hub's check of an offer
// (`/api/library/check`, the tile's Share dialog) and the gallery's check of an idea and of the starters
// (`pnpm gallery:check`) say these; none of them stops an offer, a proposal or a take.
//
// The page is anyone's text: one pass over it, a stack of open elements of bounded depth, and work
// that grows with its length only.

import { say } from './said.ts';
import type { LibraryWarning } from './shared/types.ts';

/** Elements that never have content, so never a closing tag. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements whose content is text, not markup, up to their closing tag. */
const RAW = new Set(['script', 'style', 'textarea', 'title', 'template']);
const MAX_DEPTH = 512;
const MAX_WARNINGS = 5;
/**
 * A tag, a comment or a declaration, found from one `<` on. A tag's attributes end at the next `<`
 * or `>`, so every character is read by one try at most (a `>` inside a quoted value ends it early,
 * which is good enough for a warning).
 */
const TAG_SOURCE = /<!--[\s\S]*?(?:-->|$)|<![^<>]*>?|<\/?([a-zA-Z][a-zA-Z0-9-]*)([^<>]*)>?/;
const CLASS = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const TYPE = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const ROLE_IMG = /(?:^|\s)role\s*=\s*["']?img\b/i;
const SRC = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
/** A chart library from a CDN, by its name in a script's address. */
const CHART_LIBRARY = /chart\.js|chartjs|\/d3@|\/d3\/|echarts|apexcharts|plotly|uplot|vega|highcharts|frappe-charts/i;

function attr(re: RegExp, attrs: string): string | null {
  const m = re.exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

/** The fields, selects, text areas and forms of a page outside `.t-detail`, with their lines; and whether it draws a chart. */
export function readCover(html: string): { outside: { element: string; line: number }[]; chart: boolean } {
  const outside: { element: string; line: number }[] = [];
  /** Open elements: their names, and whether each is inside `t-detail` (itself or above). */
  const stack: { name: string; detail: boolean }[] = [];
  const open = new Map<string, number>();
  const lower = html.toLowerCase();
  let chart = false;
  let line = 1;
  let at = 0;
  const advance = (to: number) => {
    for (let i = at; i < to; i++) if (html.charCodeAt(i) === 10) line++;
    at = to;
  };
  // Its own regular expression: `lastIndex` is this call's.
  const TAG = new RegExp(TAG_SOURCE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = TAG.exec(html))) {
    if (m[0].length === 0) {
      TAG.lastIndex++;
      continue;
    }
    advance(m.index);
    const raw = m[1];
    if (!raw) continue;
    const name = raw.toLowerCase();
    const closing = m[0][1] === '/';
    const inDetail = stack.length > 0 && stack[stack.length - 1]!.detail;
    if (closing) {
      // Up to its own element, when it is open; a stray closing tag closes nothing.
      if ((open.get(name) ?? 0) > 0) {
        while (stack.length) {
          const top = stack.pop()!;
          open.set(top.name, (open.get(top.name) ?? 1) - 1);
          if (top.name === name) break;
        }
      }
      continue;
    }
    const attrs = m[2] ?? '';
    const classes = (attr(CLASS, attrs) ?? '').split(/\s+/);
    const detail = inDetail || classes.includes('t-detail');
    if (name === 'canvas' || (name === 'svg' && ROLE_IMG.test(attrs)) || (name === 'script' && CHART_LIBRARY.test(attr(SRC, attrs) ?? ''))) chart = true;
    const field =
      name === 'select' || name === 'textarea' || name === 'form' ||
      (name === 'input' && !['checkbox', 'radio', 'hidden'].includes((attr(TYPE, attrs) ?? 'text').trim().toLowerCase()));
    if (field && !detail && outside.length < MAX_WARNINGS) outside.push({ element: name === 'input' ? `<input type="${(attr(TYPE, attrs) ?? 'text').trim().toLowerCase().slice(0, 20)}">` : `<${name}>`, line });
    if (RAW.has(name)) {
      // Its text is no markup: on after its closing tag.
      const end = lower.indexOf(`</${name}`, TAG.lastIndex);
      TAG.lastIndex = end === -1 ? html.length : end;
      continue;
    }
    if (VOID.has(name) || m[0].endsWith('/>')) continue;
    if (stack.length < MAX_DEPTH) {
      stack.push({ name, detail });
      open.set(name, (open.get(name) ?? 0) + 1);
    }
  }
  return { outside, chart };
}

/**
 * The warnings about a tile's cover: a field outside `t-detail` in its page, and a default size over
 * 4x4 that is not a chart's 6x4 at most.
 */
export function coverWarnings(html: string | null, size: { w: number; h: number } | null | undefined, page = 'index.html', manifest = 'widget.json'): LibraryWarning[] {
  const warnings: LibraryWarning[] = [];
  const read = html === null ? { outside: [], chart: false } : readCover(html);
  for (const { element, line } of read.outside) {
    const s = say('library.warning.cover_field', { element });
    warnings.push({ file: page, line, reason: 'cover_field', message: s.text, ...(s.said ? { messageSaid: s.said } : {}) });
  }
  if (size && Number.isInteger(size.w) && Number.isInteger(size.h) && (size.w > 4 || size.h > 4) && !(read.chart && size.w <= 6 && size.h <= 4)) {
    const s = say('library.warning.cover_size', { w: size.w, h: size.h });
    warnings.push({ file: manifest, line: null, reason: 'cover_size', message: s.text, ...(s.said ? { messageSaid: s.said } : {}) });
  }
  return warnings;
}
