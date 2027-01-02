import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  DEFAULT_THEME,
  STYLE_LOOKS,
  lookTones,
  pageParts,
  themeCssVariables,
  TILE_BACKDROP,
  withAlpha,
  type ThemeFile,
  type ThemeTokens,
} from '../shared/index.ts';
import { loadSoon, type Chunk } from '../chunks.ts';
import { formatDate, formatRelative, t } from '../i18n/index.ts';
import { drawnTheme, still } from './lite.ts';
import { lookFonts } from './fonts.ts';

// --- theme --------------------------------------------------------------------------------

const darkQuery = '(prefers-color-scheme: dark)';

function subscribeDark(callback: () => void): () => void {
  const media = window.matchMedia(darkQuery);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

export const prefersDark = (): boolean => window.matchMedia(darkQuery).matches;

/** The look before anything says another: the standard look in the system's light or dark. While a board loads, page/waiting.ts. */
export const WAITING_THEME: ThemeFile = { ...DEFAULT_THEME, mode: 'auto' };

/** Theme tokens for theme.json as this device draws them (lite.ts), following the system colour scheme when the mode is `auto`. */
export function useThemeTokens(theme: ThemeFile | undefined): ThemeTokens {
  const dark = useSyncExternalStore(subscribeDark, prefersDark);
  const key = JSON.stringify(theme ?? DEFAULT_THEME);
  // Keyed on content: a board refresh with an unchanged theme must not restyle every widget.
  return useMemo(() => drawnTheme(JSON.parse(key) as ThemeFile, dark), [key, dark]);
}

/**
 * The next change of the look is one the person makes on this page (the Look settings: a style, a
 * plate, light or dark): only that one may play the reveal. The first
 * look after a load, and a change that comes from the hub (another tab, the builder, a restore), are
 * applied at once.
 */
let revealUntil = 0;
const REVEAL_WITHIN_MS = 1000;

/** Puts the newest look on the root. A transition calls it a moment later, when the look may have changed again. */
let applyNewest: () => void = () => {};

/** The variables a look has set on the root besides the board's own (lookTones), to take away with it. */
let tonesSet: readonly string[] = [];

export function revealNextLook(): void {
  revealUntil = performance.now() + REVEAL_WITHIN_MS;
}

/** Tells the device the colour around the page, which it may give the bar with the clock: the body's own (--page-edge). */
export function showPageEdge(): void {
  const colour = getComputedStyle(document.body).backgroundColor;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute('content', colour);
}

/**
 * Puts the tokens on the shell's own root as the same CSS variables widgets get, and the style, font
 * size and tile translucency as attributes and variables the stylesheet reads.
 * The shell's `--board-surface` stays solid: only tiles are translucent. `known` is false while the
 * page does not know the board's own theme yet (it loads): the root then says so (`data-look`
 * "pending"), and the stylesheet shows the plain background of the system's light or dark and nothing
 * of a style. A change of the light or dark scheme, the style or the colour plate that the person made
 * on this page animates with the View Transitions API where the browser has it and the page is not
 * still (lite.ts); nothing else does. `standard` says that the tokens are the standard look's, shown
 * because no board's look is there (`data-standard` on the root), so that a page opened next keeps
 * the standard look whole (StandardLookUnlessBoard). The look's fonts, where it brings any, are
 * loaded now; until they are there its text shows in the next font of the stack.
 */
export function useApplyTheme(tokens: ThemeTokens, known = true, standard = false): void {
  useEffect(() => void lookFonts(tokens.style), [tokens.style]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const prevKey = root.dataset.themeKey;
    // A colour plate shows in the page colour; its name is not among the tokens.
    const nextKey = `${tokens.mode}:${tokens.style}:${tokens.variant ?? ''}:${tokens.bg}`;
    const apply = () => {
      for (const [name, value] of Object.entries(themeCssVariables(tokens))) root.style.setProperty(name, value);
      const { gap } = STYLE_LOOKS[tokens.style];
      const { variables, marks } = pageParts(tokens);
      const tones = { ...(gap === undefined ? {} : { '--grid-gap': `${gap}px` }), ...lookTones(tokens), ...variables };
      if (marks) root.dataset.parts = marks;
      else delete root.dataset.parts;
      for (const name of tonesSet) if (!(name in tones)) root.style.removeProperty(name);
      for (const [name, value] of Object.entries(tones)) root.style.setProperty(name, value);
      tonesSet = Object.keys(tones);
      root.style.colorScheme = tokens.mode;
      root.dataset.mode = tokens.mode;
      root.dataset.density = tokens.density;
      root.dataset.style = tokens.style;
      if (tokens.variant) root.dataset.variant = tokens.variant;
      else delete root.dataset.variant;
      root.dataset.fontSize = tokens.fontSize;
      root.dataset.themeKey = nextKey;
      if (standard) root.dataset.standard = '';
      else delete root.dataset.standard;
      if (known) delete root.dataset.look;
      else root.dataset.look = 'pending';
      root.style.setProperty('--fs', String(tokens.zoom));
      if (tokens.tileOpacity < 1) {
        root.dataset.translucent = '';
        root.style.setProperty('--tile-fill', withAlpha(tokens.surface, tokens.tileOpacity));
        root.style.setProperty('--tile-backdrop', TILE_BACKDROP[tokens.mode].filter);
      } else {
        delete root.dataset.translucent;
        root.style.removeProperty('--tile-fill');
        root.style.removeProperty('--tile-backdrop');
      }
      showPageEdge();
    };

    applyNewest = apply;
    const asked = performance.now() < revealUntil;
    revealUntil = 0;
    const startViewTransition = (document as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
    if (asked && known && prevKey && prevKey !== nextKey && !still() && typeof startViewTransition === 'function') {
      try {
        startViewTransition.call(document, () => applyNewest());
        return;
      } catch {
        // Fall through to synchronous update when a transition cannot start.
      }
    }
    apply();
  }, [tokens, known, standard]);
}

// --- routing ------------------------------------------------------------------------------

const NAVIGATE = 'shell:navigate';

function subscribePath(callback: () => void): () => void {
  window.addEventListener('popstate', callback);
  window.addEventListener(NAVIGATE, callback);
  return () => {
    window.removeEventListener('popstate', callback);
    window.removeEventListener(NAVIGATE, callback);
  };
}

export function usePath(): string {
  return useSyncExternalStore(subscribePath, () => window.location.pathname);
}

/** Whether the window meets a media query, now and whenever that changes. */
export function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

/** The address's query (`?full`), which the page reads besides its path. */
export function useSearch(): string {
  return useSyncExternalStore(subscribePath, () => window.location.search);
}

/**
 * The address's query with one part of it set (`''`: named without a value, as in `?full`) or, with
 * null, taken out; the other parts stay as they are written.
 */
export function searchWith(name: string, value: string | null, search: string = window.location.search): string {
  const parts = search.replace(/^\?/, '').split('&').filter(Boolean);
  const at = parts.findIndex((part) => part.split('=')[0] === name);
  if (value === null) return at === -1 ? search : joined(parts.filter((_, i) => i !== at));
  const part = value === '' ? name : `${name}=${encodeURIComponent(value).replaceAll('%3A', ':')}`;
  return joined(at === -1 ? [...parts, part] : parts.map((each, i) => (i === at ? part : each)));
}

function joined(parts: readonly string[]): string {
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/** Changes the address's query in place: the same history entry, with its state. */
export function replaceSearch(search: string): void {
  if (search === window.location.search) return;
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}${window.location.hash}`);
  window.dispatchEvent(new Event(NAVIGATE));
}

/**
 * Goes to another address of the page. `state` is kept with the history entry; `scroll: false` keeps
 * the page where it is (the settings window, which opens over the board).
 */
export function navigate(to: string, options: { replace?: boolean; state?: unknown; scroll?: boolean } = {}): void {
  if (to === window.location.pathname) return;
  if (options.replace) window.history.replaceState(options.state ?? null, '', to);
  else window.history.pushState(options.state ?? null, '', to);
  window.dispatchEvent(new Event(NAVIGATE));
  if (options.scroll !== false) window.scrollTo(0, 0);
}

/**
 * Goes back over the entry that the page pushed last. A tile's frame can push entries of its own, with a link to a
 * part of its page or `history.pushState`, and `history.back()` takes them first: the frame goes back, and the page
 * hears nothing of it. The Navigation API counts the page's own entries alone.
 */
export function goBack(): void {
  // Browsers from before 2026 may lack it.
  if (!('navigation' in window) || !window.navigation.canGoBack) return window.history.back();
  const { committed, finished } = window.navigation.back();
  // Something else that went elsewhere meanwhile ends it, which is no fault.
  for (const end of [committed, finished]) end?.catch(() => {});
}

/**
 * Goes to another page with a full load, so that the shell's policy is made for it: between the
 * board and a page, and after the frame hosts changed.
 */
export function loadPage(url: string): void {
  window.location.assign(url);
}

/**
 * Whether the history entry the browser shows now is one this page pushed with `marker` set in its
 * state (the settings window's, the chat's on a phone): closing what it opened goes back.
 */
export function pushedEntry(marker: string): boolean {
  const state: unknown = window.history.state;
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[marker] === true;
}

/** The marker of the history entry pushed for the settings window. */
export const SETTINGS_ENTRY = 'settings';

/** Click handler for in-app links that keeps modified clicks (new tab, etc.) working. */
export function linkTo(to: string) {
  return (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    navigate(to);
  };
}

// --- parts that load on their own ------------------------------------------------------------

/**
 * A part of the page that loads on its own (chunks.ts), asked for as soon as this is drawn: null until
 * it is there, and `failed` when it did not come; `retry` asks again. One that was loaded before is
 * there at once.
 */
export function useChunk<T>(chunk: Chunk<T>): { part: T | null; failed: boolean; retry: () => void } {
  const [, update] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const part = chunk.loaded;
  const there = part !== null;
  useEffect(() => {
    if (there) return;
    let active = true;
    setFailed(false);
    chunk().then(
      () => active && update((n) => n + 1),
      () => active && setFailed(true),
    );
    return () => {
      active = false;
    };
  }, [chunk, there, attempt]);
  return { part, failed: failed && !there, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

/** Has the page load the part soon (chunks.ts, `loadSoon`), before anybody opens what is in it. `there`: something here can open it. */
export function useSoon(chunk: Chunk<unknown>, there: boolean): void {
  useEffect(() => (there ? loadSoon(chunk) : undefined), [chunk, there]);
}

// --- time ---------------------------------------------------------------------------------

const MAX_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * The current time, refreshed when the next of `deadlines` passes (and at least hourly), so
 * entries with an `until` disappear on time without polling.
 */
export function useNowUntil(deadlines: readonly number[]): number {
  const [now, setNow] = useState(() => Date.now());
  const next = deadlines.filter((t) => t > now).reduce((a, b) => Math.min(a, b), Infinity);
  useEffect(() => {
    const delay = Math.min(Math.max(next - Date.now() + 50, 0), MAX_TIMEOUT_MS);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [next, now]);
  return now;
}

/** Today's date, refreshed every minute. */
export function useToday(): Date {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setToday(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return today;
}

/** The current time, refreshed every `intervalMs`, for texts such as "5 minutes ago". */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/** "just now", "5 minutes ago", "yesterday", "in 10 minutes". */
export function relativeTime(iso: string, now: number): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const seconds = Math.round((time - now) / 1000);
  // Less than a minute either way is "just now": a notice that has just arrived may carry a time a
  // little ahead of the page's clock.
  if (Math.abs(seconds) < 60) return t('just now');
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return formatRelative(Math.round(seconds / size), unit);
  }
  return formatRelative(Math.round(seconds / 60), 'minute');
}

/** A day in words: "Friday, 25 December". */
export const dayText = (day: Date): string => formatDate(day, { weekday: 'long', day: 'numeric', month: 'long' });

/** A full local date and time, for tooltips next to a relative time. */
export function fullTime(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  return formatDate(time, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * Brings `ref` to the top of what scrolls around it once `active`, and keeps it there while the
 * content around it still changes size (rows that load, fonts, a longer language), until the person
 * scrolls, presses a key or a pointer, or two seconds have passed. The first look waits for the next
 * frame: a dialog that holds it opens (showModal) in its own effect, which runs after its children's,
 * and an element in a closed dialog cannot be scrolled to.
 */
export function useReveal(ref: React.RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    let done = false;
    const reveal = () => {
      if (!done) element.scrollIntoView({ block: 'start' });
    };
    const frame = requestAnimationFrame(reveal);
    const observer = new ResizeObserver(() => requestAnimationFrame(reveal));
    observer.observe(element.closest('dialog') ?? document.body);
    for (let child = element.parentElement?.firstElementChild; child; child = child.nextElementSibling) observer.observe(child);
    const stop = () => {
      done = true;
      observer.disconnect();
    };
    const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    for (const name of events) window.addEventListener(name, stop, { capture: true, passive: true });
    const timer = window.setTimeout(stop, 2000);
    return () => {
      stop();
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, stop, { capture: true });
    };
  }, [ref, active]);
}

/** Closes a popover on Escape and on a pointer press outside it (or outside `keepOpen`). */
/**
 * A popover placed under its button (`at.top`, fixed to the screen): when it would go past the
 * bottom of the screen, as from a tile low on a phone, it opens above the button (`at.above` is the
 * button's top) or as high as the screen lets it, so that all of it can be reached.
 */
export function useOnScreen(ref: React.RefObject<HTMLElement | null>, at: { top: number; above: number; right?: number }): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const { height, width } = element.getBoundingClientRect();
    // With larger text the popover is zoomed, and its own pixels with it.
    const zoom = Number(getComputedStyle(element).zoom) || 1;
    const bottom = window.innerHeight - 8;
    const top = at.top + height <= bottom ? at.top : Math.max(8, Math.min(at.above - 6 - height, bottom - height));
    element.style.top = `${top / zoom}px`;
    // Its right edge is the button's: from a button near the screen's start it moves in from the left edge.
    if (at.right !== undefined) element.style.right = `${Math.max(8, Math.min(at.right, window.innerWidth - 8 - width)) / zoom}px`;
  }, [ref, at]);
}

/**
 * A menu or popover that closes on a press outside it (but on `keepOpen`) and on Escape (`onEscape`,
 * which may also give the focus back to its button). Escape closes it and nothing else: taken before
 * anything under it sees the key, it never reaches the dialog the menu is in (a tile's sheet, the
 * settings window), whose cancel it would be.
 */
export function useDismiss(ref: React.RefObject<HTMLElement | null>, onClose: () => void, keepOpen?: string, onEscape: () => void = onClose): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (ref.current?.contains(target)) return;
      if (keepOpen && (target as Element).closest?.(keepOpen)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [ref, onClose, keepOpen, onEscape]);
}

const NARROW = '(max-width: 720px)';

function subscribeNarrow(callback: () => void): () => void {
  const media = window.matchMedia(NARROW);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

/** Whether the screen is narrow: the grid stands in one column there, in the phone's order. */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches);
}
