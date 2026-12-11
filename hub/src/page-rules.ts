// What a tile's page may not do, read from its text: load anything but scripts from the two code
// hosts, open a connection, use the browser's storage, load code while it runs, or navigate (an idea
// from a gallery is a stranger's material, held to the same). The hub never relies on this alone:
// every widget document is served with its content security policy and in its sandbox, which is
// what holds whatever the text says. This is the first check, before an idea is listed or a
// contribution is made: a page whose text asks for what the policy would refuse is not taken, and
// the person who wrote it learns why with the line.
//
// It reads the whole document as it is written, comments included: a word in a comment that names
// what a page may not do is a fault too, so that nothing can hide behind what a reader takes for a
// comment (`"//"; fetch(…)` on one line). It reads names as they are written, so code that names
// what it uses another way (`fetch.call(…)`, `globalThis.fetch?.(…)`, `location["href"]`, a name
// built at run time) passes it; the page's policy refuses those when they run.
//
// For a page shared with everyone (`pinned`) it also asks that every script
// loaded from elsewhere names an exact version and carries its hash, so that what was judged is what
// runs.
//
// Its work grows with the length of the text and nothing else:
// tags are read by a small scanner that passes each character once, and every expression below is
// one that cannot go back over the text. It counts its steps against a budget; one that runs out
// says so instead of finishing.

/** Why a page breaks the rules for all pages or for shared pages, each with a sentence of its own (hub/src/said.ts, `gallery.problem.page.*`). */
type PageFault = 'connects' | 'storage' | 'code' | 'remote' | 'script_source' | 'navigates' | 'imports' | 'unpinned' | 'unhashed';

interface PageProblem {
  /** 1 and up. */
  line: number;
  fault: PageFault;
  /** For `script_source`: the host the script names; for `unpinned` and `unhashed`: the address. Cut, without control characters. */
  host?: string;
}

/** Steps of work left to a check (the same budget in the check and in a hub). */
export interface StepBudget {
  left: number;
}

/** Where scripts may come from. */
const SCRIPT_HOSTS = ['https://cdn.jsdelivr.net/', 'https://cdnjs.cloudflare.com/'] as const;

/**
 * Names of what opens a connection, keeps state in the browser, or loads code at run time. Each is a
 * word, perhaps a space, and a fixed sign: none can go back over the text.
 */
const CODE_RULES: readonly [RegExp, PageFault][] = [
  [/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b|\bRTCPeerConnection\b|\bRTCDataChannel\b|\bWebTransport\b/g, 'connects'],
  [/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\bdocument\s*\.\s*cookie\b|\bcookieStore\b|\bcaches\s*\./g, 'storage'],
  [/\bimport\s*\(|\bimportScripts\b|\bnew\s+(?:Shared)?Worker\b|\bserviceWorker\b|\baudioWorklet\b|\bpaintWorklet\b/g, 'code'],
  // The frame's own address: `location.href = …`, `location.assign(…)`, `window.location = …`; a bare
  // `location = …` is looked at below, with what stands before it.
  [/\blocation\s*\.\s*(?:href\s*=(?!=)|assign\b|replace\b|reload\b)|\b(?:window|document|self|top|parent|globalThis|frames)\s*\.\s*location\s*=(?!=)|\bwindow\s*\.\s*open\s*\(|\bnavigation\s*\.\s*navigate\b/g, 'navigates'],
  // CSS: a stylesheet from elsewhere (a `url(` is looked at below).
  [/@import\b/g, 'remote'],
];
/** A bare assignment of the frame's address; what stands before it decides (a declaration, another object's property). */
const BARE_LOCATION = /\blocation\s*=(?!=)/g;
/** A `url(` of CSS; what follows it decides (a picture in a `data:` address, or `#`, is inline). */
const CSS_URL = /\burl\(/g;
/** A module imported from elsewhere by a script's text (`import x from "https://…"`, `import "//…"`, `export … from`). */
const MODULE_FROM = /\b(?:from|import)\s*["']\s*(?:https?:)?\/\//g;

/** Tags that load another document, a stylesheet or a font, whatever their attributes say. */
const DOCUMENT_TAGS = new Set(['link', 'iframe', 'frame', 'frameset', 'object', 'embed', 'portal', 'applet', 'base']);
/** Attributes that load what they name (on any tag but a link, whose href opens a new tab). */
const LOADING_ATTRIBUTES = new Set(['src', 'srcset', 'href', 'xlink:href', 'poster', 'data', 'background', 'lowsrc', 'dynsrc', 'longdesc', 'manifest', 'icon', 'imagesrcset']);
/** What such an attribute may say: something inline, or nothing. */
const INLINE_VALUE = /^(?:data:|blob:|#|$)/i;

/** An exact version: a release, never a range, a tag such as `latest`, or a branch. */
const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?`;
/** The addresses on the two CDNs that name one exact version of one file or package. */
const PINNED_ADDRESSES: readonly RegExp[] = [
  // jsDelivr from npm: /npm/<package>@<version>/…, a scoped package too.
  new RegExp(String.raw`^https://cdn\.jsdelivr\.net/npm/(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*@${SEMVER}(?:/[^?#]*)?$`, 'i'),
  // jsDelivr from GitHub: /gh/<user>/<repository>@<commit>/…, by a full commit (a tag or a branch can move).
  /^https:\/\/cdn\.jsdelivr\.net\/gh\/[a-z0-9][a-z0-9-]*\/[a-z0-9._-]+@[0-9a-f]{40}\/[^?#]+$/i,
  // cdnjs: /ajax/libs/<library>/<version>/<file>.
  /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/[A-Za-z0-9._-]+\/\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?\/[^?#]+$/,
];
/** One hash of `integrity`: SHA-384 or SHA-512, in base64. */
const STRONG_HASH = /^(?:sha384-[A-Za-z0-9+/]{64}|sha512-[A-Za-z0-9+/]{86}==)$/;

function lineFinder(text: string): (index: number) => number {
  const ends: number[] = [];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) ends.push(i);
  return (index) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid]! < index) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
}

/** Control characters and those that change the direction of text, left out of a host as a fault names it. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const shownHost = (src: string): string => {
  const host = /^(?:[a-z][a-z0-9+.-]*:)?\/\/([^/?#\s]{1,200})/i.exec(src)?.[1] ?? src;
  return host.replace(HIDDEN, '').slice(0, 80) || '?';
};
const shownAddress = (src: string): string => src.replace(HIDDEN, '').slice(0, 160) || '?';

/** One tag as the scanner read it: its name in lower case, its attributes (the first of each name), where it starts. */
interface ScannedTag {
  name: string;
  attributes: Map<string, string>;
  index: number;
}

const isSpace = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
const isLetter = (c: number): boolean => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);

/**
 * The start tags of a text, read as a browser's tokenizer reads them, in one pass: a `<` and a
 * letter start a tag; its name goes to a space, `/` or `>`; an attribute's name to a space, `/`,
 * `>` or `=`; its value is quoted (to the same quote) or goes to a space or `>`; the tag ends at the
 * first `>` outside a quoted value. A `<` inside a tag is part of what it stands in (so
 * `<img src=https://x/p<b>` has its `src`). A tag that has no end runs to the end of the text, as a
 * browser drops it, and the scan stops there. Every character is looked at once.
 */
export function scanTags(html: string, budget: StepBudget = { left: Infinity }, max = 100_000): ScannedTag[] {
  const tags: ScannedTag[] = [];
  const n = html.length;
  let i = 0;
  while (i < n && tags.length < max) {
    const open = html.indexOf('<', i);
    if (open === -1) break;
    budget.left -= open - i + 1;
    if (budget.left < 0) break;
    if (open + 1 >= n || !isLetter(html.charCodeAt(open + 1))) {
      i = open + 1;
      continue;
    }
    let at = open + 1;
    while (at < n && !isSpace(html.charCodeAt(at)) && html[at] !== '/' && html[at] !== '>') at++;
    const name = html.slice(open + 1, at).toLowerCase();
    const attributes = new Map<string, string>();
    let ended = false;
    while (at < n) {
      const c = html.charCodeAt(at);
      if (isSpace(c) || html[at] === '/') {
        at++;
        continue;
      }
      if (html[at] === '>') {
        ended = true;
        at++;
        break;
      }
      // An attribute's name: a `=` at its very start belongs to the name, as the tokenizer has it.
      const nameStart = at;
      at++;
      while (at < n && !isSpace(html.charCodeAt(at)) && html[at] !== '/' && html[at] !== '>' && html[at] !== '=') at++;
      const key = html.slice(nameStart, at).toLowerCase();
      while (at < n && isSpace(html.charCodeAt(at))) at++;
      let value = '';
      if (html[at] === '=') {
        at++;
        while (at < n && isSpace(html.charCodeAt(at))) at++;
        const quote = html[at];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, at + 1);
          if (close === -1) {
            at = n;
            break;
          }
          value = html.slice(at + 1, close);
          at = close + 1;
        } else {
          const valueStart = at;
          while (at < n && !isSpace(html.charCodeAt(at)) && html[at] !== '>') at++;
          value = html.slice(valueStart, at);
        }
      }
      if (!attributes.has(key)) attributes.set(key, value.trim());
    }
    budget.left -= at - open;
    if (!ended || budget.left < 0) break;
    tags.push({ name, attributes, index: open });
    i = at;
  }
  return tags;
}

/** At most this many faults of a page: enough to fix it by. */
const MAX_PROBLEMS = 40;

/** Why a script loaded from elsewhere is not pinned (`unpinned`) or not hashed (`unhashed`), or null when it is both. */
function pinFault(src: string, attributes: ReadonlyMap<string, string>): 'unpinned' | 'unhashed' | null {
  if (!PINNED_ADDRESSES.some((pattern) => pattern.test(src))) return 'unpinned';
  const hashes = (attributes.get('integrity') ?? '').split(/\s+/).filter(Boolean);
  if (hashes.length === 0 || !hashes.every((h) => STRONG_HASH.test(h))) return 'unhashed';
  const cross = attributes.get('crossorigin');
  if (cross === undefined || (cross !== '' && cross.toLowerCase() !== 'anonymous')) return 'unhashed';
  return null;
}

interface PageCheck {
  problems: PageProblem[];
  /** The budget ran out before the page was read whole. */
  exhausted: boolean;
}

/**
 * The faults of a page, each once per line and kind, in order. Scripts only from the
 * two CDNs; no other document, stylesheet, font, picture or media from anywhere (everything inline,
 * as `data:` or `blob:`); no connection, no browser storage, no code loaded at run time, no
 * navigation of its own frame and no window opened. With `pinned`: every script from elsewhere at an
 * exact version and with `integrity` and `crossorigin`, and no module imported from elsewhere.
 */
export function checkPage(html: string, options: { pinned?: boolean; budget?: StepBudget } = {}): PageCheck {
  const budget = options.budget ?? { left: Infinity };
  const lineOf = lineFinder(html);
  const found = new Map<string, PageProblem>();
  const add = (index: number, fault: PageFault, host?: string) => {
    if (found.size >= MAX_PROBLEMS) return;
    const line = lineOf(index);
    const key = `${line}:${fault}`;
    if (!found.has(key)) found.set(key, { line, fault, ...(host === undefined ? {} : { host }) });
  };
  const done = (exhausted: boolean): PageCheck => ({ problems: [...found.values()].sort((a, b) => a.line - b.line || (a.fault < b.fault ? -1 : 1)), exhausted });
  /** Every match of a pattern, each one passed to `take`; a pass over the text costs its length. */
  const each = (rule: RegExp, take: (match: RegExpExecArray) => void): boolean => {
    budget.left -= html.length;
    if (budget.left < 0) return false;
    const pattern = new RegExp(rule.source, rule.flags);
    let match: RegExpExecArray | null;
    let count = 0;
    while ((match = pattern.exec(html)) && count++ < 10_000) {
      if (match[0].length === 0) pattern.lastIndex++;
      budget.left -= match[0].length + 1;
      take(match);
    }
    return budget.left >= 0;
  };
  for (const [rule, fault] of CODE_RULES) if (!each(rule, (m) => add(m.index, fault))) return done(true);
  // A bare `location = …`, looked back at over at most 64 spaces.
  const bare = each(BARE_LOCATION, (m) => {
    let k = m.index - 1;
    const stop = Math.max(0, m.index - 64);
    while (k >= stop && isSpace(html.charCodeAt(k))) k--;
    // After a word (`const location =`, `return location =`), `$` or a dot (`a.location =`): not the frame's own.
    if (k >= 0 && /[\w$.]/.test(html[k]!)) return;
    add(m.index, 'navigates');
  });
  if (!bare) return done(true);
  // `url(` of CSS: only a picture or a font in a `data:` address, or `#`, is inline.
  const urls = each(CSS_URL, (m) => {
    let k = m.index + m[0].length;
    while (k < html.length && isSpace(html.charCodeAt(k))) k++;
    if (html[k] === '"' || html[k] === "'") k++;
    while (k < html.length && isSpace(html.charCodeAt(k))) k++;
    budget.left -= k - m.index;
    if (!html.startsWith('data:', k) && html[k] !== '#') add(m.index, 'remote');
  });
  if (!urls) return done(true);
  if (options.pinned && !each(MODULE_FROM, (m) => add(m.index, 'imports'))) return done(true);
  for (const tag of scanTags(html, budget)) {
    const { name, attributes } = tag;
    if (DOCUMENT_TAGS.has(name)) {
      add(tag.index, 'remote');
      continue;
    }
    if (name === 'meta' && (attributes.get('http-equiv') ?? '').toLowerCase() === 'refresh') add(tag.index, 'navigates');
    const target = (attributes.get('target') ?? '').toLowerCase();
    if (target === '_self' || target === '_top' || target === '_parent') add(tag.index, 'navigates');
    if (name === 'script') {
      const src = attributes.get('src');
      if (src === undefined) continue;
      if (!SCRIPT_HOSTS.some((host) => src.startsWith(host))) add(tag.index, 'script_source', shownHost(src));
      else if (options.pinned) {
        const fault = pinFault(src, attributes);
        if (fault) add(tag.index, fault, shownAddress(src));
      }
      continue;
    }
    if (name === 'a' || name === 'area' || name === 'form') continue;
    for (const [key, value] of attributes) {
      if (LOADING_ATTRIBUTES.has(key) && !INLINE_VALUE.test(value)) {
        add(tag.index, 'remote');
        break;
      }
    }
    // A style attribute is read by the rules above with the rest of the text.
  }
  return done(budget.left < 0);
}

/** The faults of a page by the rules for every page alone (no budget, not pinned). */
export function pageProblems(html: string): PageProblem[] {
  return checkPage(html).problems;
}
