// @ts-check
// Widget SDK. The hub inlines this file into every widget document,
// before any other script, with the placeholder in the last line replaced by a JSON object.
// What stands between a line `/* <pages> */` and one `/* </pages> */` goes only into a document that names one of its
// parts (PARTS in crates/document/src/sdk.rs): nothing outside may lean on it.
// Keep it dependency-free, and never write the closing script tag or an HTML comment opener here.
(function (config) {
  'use strict';

  var SET_DATA_TIMEOUT_MS = 30000;
  /** A query's answer comes within its 5 seconds and the hub's 5 more; past this the board did not answer. */
  var QUERY_TIMEOUT_MS = 20000;
  var MAX_DATA_BYTES = 1024 * 1024;
  /** board.update tries this often in all before it gives up; the page lets no more through (RETRY_MOST, WidgetFrame.tsx). */
  var UPDATE_TRIES = 5;
  /**
   * Before each new try, board.update waits a moment, at random and a little longer each time, so
   * that two people writing at full speed do not keep meeting each other in step.
   */
  var UPDATE_BACKOFF_MS = 30;
  var MAX_ERROR_REPORTS = 20;
  /** On a cover that stands still a script's animation goes on this often, and at full speed for a while after something happened. */
  var STILL_STEP_MS = 1000;
  var LIVELY_MS = 3000;
  /** A mark's value as JSON, and a key's length. */
  var MARK_MAX_BYTES = 1024;
  var MARK_KEY_MAX_LENGTH = 120;
  /** The most keys one clear names. */
  var MARK_CLEAR_KEYS_MAX = 500;
  /** @type {Array<[string, keyof BoardThemeTokens, string]>} */
  var CSS_VARIABLES = [
    ['--board-bg', 'bg', ''],
    ['--board-surface', 'surface', ''],
    ['--board-fg', 'fg', ''],
    ['--board-muted', 'muted', ''],
    ['--board-border', 'border', ''],
    ['--board-accent', 'accent', ''],
    ['--board-accent-fg', 'accentFg', ''],
    ['--board-danger', 'danger', ''],
    ['--board-warning', 'warning', ''],
    ['--board-success', 'success', ''],
    ['--board-radius', 'radius', 'px'],
    ['--board-font', 'font', ''],
    ['--board-gap', 'gap', 'px'],
    ['--board-shadow', 'shadow', ''],
    ['--board-glow', 'glow', ''],
  ];

  /**
   * What every tile gets before its own styles: the board's type on the body, tabular figures, a
   * type scale, two spacing steps and a few parts (`t-` classes). It sits in the cascade layer
   * `board`, which comes first and so loses to every rule the tile writes itself, layered or not.
   *
   * The cover does not scroll in its frame, also where its page is longer than the tile: the browser
   * passes a swipe that nothing in the frame can take on to the board, so a finger that starts on a
   * tile scrolls the board. Nothing on the cover keeps a swipe from going on to the board either.
   *
   * `data-coming`: the page has not been given its data. It is see-through then, and the board's plain
   * tile shows in its place, not a "nothing here yet" for data that is on its way. And it is light,
   * whatever the look, as the board's page has the frame meanwhile (tile.css): only where the two
   * differ does the browser lay a ground of its own under the frame, which is white.
   */
  var BASE_CSS = `@layer board {
  :root {
    --t-xs: 11px; --t-s: 12px; --t-m: 13px; --t-l: 14px; --t-xl: 18px;
    --t-2xl: clamp(24px, 9vmin, 36px);
    --t-gap-s: 6px; --t-gap: 10px;
    --t-radius: calc(var(--board-radius, 14px) * 0.5); --t-pill: 999px;
    /* The room above the content, under the tile's title: the body's padding-top. */
    --t-top: var(--board-gap, 16px);
  }
  body {
    font: var(--t-m)/1.4 var(--board-font, system-ui, sans-serif);
    color: var(--board-fg);
    background: var(--board-surface);
  }
  *, ::before, ::after { font-variant-numeric: tabular-nums; }
  button, input, select, textarea { font: inherit; color: inherit; }
  [hidden] { display: none !important; }
  :focus-visible { outline: 2px solid var(--board-accent); outline-offset: 1px; }

  .t-muted { color: var(--board-muted); }
  .t-label {
    margin: 0; font-size: var(--t-xs); font-weight: 600; letter-spacing: 0.05em;
    text-transform: uppercase; color: var(--board-muted);
  }
  /* The number a tile is about, and the line that leads one without a number. */
  .t-figure { font-size: clamp(26px, 11vmin, 40px); font-weight: 650; line-height: 1.05; letter-spacing: -0.02em; white-space: nowrap; }
  .t-lead { font-size: clamp(16px, 6.5vmin, 20px); font-weight: 650; line-height: 1.25; }
  .t-row { display: flex; align-items: center; gap: var(--t-gap); padding: 7px 0; }
  .t-row + .t-row { border-top: 1px solid var(--board-border); }
  .t-chip {
    display: inline-block; padding: 0 7px; border-radius: var(--t-pill); white-space: nowrap;
    font-size: var(--t-s); font-weight: 600; color: var(--board-fg);
    background: color-mix(in srgb, var(--board-muted) 14%, var(--board-surface));
  }
  .t-chip.t-warn { background: color-mix(in srgb, var(--board-warning) 22%, var(--board-surface)); }
  .t-chip.t-urgent { background: var(--board-danger); color: var(--board-surface); }
  /* What is today, on a card of its own. */
  .t-now {
    padding: 12px 14px; border-radius: calc(var(--board-radius, 14px) * 0.8);
    background: var(--board-accent); color: var(--board-accent-fg); box-shadow: var(--board-glow);
  }
  .t-now .t-muted { color: inherit; opacity: 0.85; }
  .t-now :focus-visible { outline-color: currentColor; }
  /* A box to tick: a button that says aria-checked or aria-pressed, or a span in one. */
  .t-check {
    position: relative; box-sizing: border-box; flex: none; display: inline-grid; place-items: center; padding: 0;
    width: var(--t-check-size, 18px); height: var(--t-check-size, 18px); cursor: inherit;
    border: 1.5px solid var(--board-muted); border-radius: 5px; background: none; color: var(--board-accent-fg);
  }
  button.t-check { cursor: pointer; }
  .t-check::before {
    content: ''; width: 28%; height: 52%; margin-top: -12%; visibility: hidden; transform: rotate(42deg);
    border: solid currentColor; border-width: 0 calc(var(--t-check-size, 18px) / 10) calc(var(--t-check-size, 18px) / 10) 0;
  }
  .t-check:is([aria-checked='true'], [aria-pressed='true']), :is([aria-checked='true'], [aria-pressed='true']) > .t-check { background: var(--board-accent); border-color: var(--board-accent); }
  .t-check:is([aria-checked='true'], [aria-pressed='true'])::before, :is([aria-checked='true'], [aria-pressed='true']) > .t-check::before { visibility: visible; }
  /* Only to look at: a dot for what is open, a tick for what is done, and no box that asks for a press. */
  .t-check:disabled, :disabled > .t-check { cursor: default; border-color: transparent; background: radial-gradient(circle, var(--board-muted) 2.5px, transparent 3px); color: var(--board-accent); }
  .t-check:disabled:is([aria-checked='true'], [aria-pressed='true']), :disabled:is([aria-checked='true'], [aria-pressed='true']) > .t-check { background: none; }
  /* How much of something: the element in it is as wide as that is. */
  .t-meter { display: block; height: 6px; border-radius: 3px; overflow: hidden; background: color-mix(in srgb, var(--board-accent) 14%, var(--board-surface)); }
  .t-meter > * { display: block; height: 100%; border-radius: 3px; background: var(--board-accent); }
  .t-button {
    box-sizing: border-box; padding: 5px 12px; border-radius: var(--t-pill); cursor: pointer; white-space: nowrap;
    border: 1px solid var(--board-border); background: var(--board-surface); color: var(--board-fg); font-weight: 600;
  }
  .t-button:hover { border-color: var(--board-accent); }
  .t-button:disabled { cursor: default; opacity: 0.6; }
  .t-primary, .t-primary:hover { background: var(--board-accent); border-color: var(--board-accent); color: var(--board-accent-fg); }
  .t-field {
    box-sizing: border-box; width: 100%; min-width: 0; padding: 6px 8px; outline: none;
    border: 1px solid var(--board-border); border-radius: var(--t-radius); background: var(--board-bg); color: var(--board-fg);
  }
  .t-field:focus { border-color: var(--board-accent); }
  .t-field::placeholder { color: var(--board-muted); }
  /* A list that scrolls fades out at its foot, so that a row cut there shows that more follows;
     at the end of the list a spacer lifts the last row clear of the fade. */
  .t-fade { mask-image: linear-gradient(to bottom, #000 calc(100% - 18px), transparent); }
  .t-fade::after { content: ''; display: block; height: 18px; }
  /* A tile with nothing in it yet asks what it would like to know. Under the question stands its own form, still blank
     (t-blank: rows, boxes and lines as they will be, each <i> a line to write on), and one button. */
  .t-empty {
    flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 10px;
    text-align: start; color: var(--board-muted);
  }
  .t-empty strong { flex: none; color: var(--board-fg); font-weight: 600; }
  .t-empty > .t-button { flex: none; margin-top: auto; }
  .t-empty > .t-button:not(.t-primary) { color: var(--board-fg); }
  /* What has no room for the whole of it begins a column of its own, outside of what shows: no row is cut. */
  .t-blank { flex: 1 1 0; align-self: stretch; min-height: 0; display: flex; flex-flow: column wrap; align-content: flex-start; overflow: hidden; }
  .t-blank > * { flex: none; box-sizing: border-box; width: 100%; }
  .t-blank i { display: block; height: 0; border-top: 1.5px solid color-mix(in srgb, var(--board-muted) 45%, var(--board-surface)); }
  :root[data-read-only] .t-blank, :root[data-read-only] .t-empty > .t-button, :root[data-view='open'] .t-blank { display: none; }
  /* In a frame of one line the empty title stays on that line and ends with an ellipsis. */
  @media (max-height: 100px) {
    .t-figure { font-size: 22px; }
    .t-lead { font-size: var(--t-l); }
    .t-blank, .t-empty > .t-button { display: none; }
    .t-empty { justify-content: center; }
    .t-empty strong { display: block; max-width: 100%; font-size: var(--t-m); line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  }
  .t-empty > svg {
    width: 34px; height: 34px; fill: none; stroke: var(--board-accent);
    stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round;
  }
  /* Opened, the question stands at the top, where the tile's contents will begin. */
  :root[data-view='open'] .t-empty { flex: none; margin: 8px 0 0; max-width: 32em; }
  :root[data-view='open'] .t-empty > .t-button { margin-top: 4px; }
  :root[data-view='open'] .t-empty > svg { width: 48px; height: 48px; }
  /* <pages> */
  /* An opened tile with pages of its own: its menu, and beside it the page. On a phone the menu is a list behind
     the page's name (.t-where, which the SDK adds). */
  .t-app { position: fixed; inset: 0; display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); background: var(--board-surface); }
  .t-app:has(> .t-menu) { grid-template-columns: 196px minmax(0, 1fr); }
  .t-app > main { box-sizing: border-box; min-width: 0; padding: var(--board-gap, 16px); overflow-y: auto; }
  .t-app :is(.t-menu, .t-popup, .t-tabs, .t-where) svg { flex: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
  .t-menu { display: flex; flex-direction: column; gap: 2px; padding: 10px 8px; overflow-y: auto; border-right: 1px solid var(--board-border); background: color-mix(in srgb, var(--board-muted) 7%, var(--board-surface)); }
  :is(.t-menu, .t-popup) > :is(button, a), .t-where {
    box-sizing: border-box; flex: none; display: flex; align-items: center; gap: 10px; width: 100%; padding: 6px 10px; cursor: pointer;
    border: 0; border-radius: var(--t-radius); background: none; color: var(--board-fg); font-weight: 600; text-align: start; text-decoration: none;
    -webkit-tap-highlight-color: transparent;
  }
  .t-menu > [data-page*='/'] { padding-inline-start: 22px; font-weight: 400; }
  .t-menu:has(svg) > [data-page*='/'] { padding-inline-start: 36px; }
  :is(.t-menu, .t-popup) > :is(button, a):is(:hover, :focus-visible), .t-popup > :has(+ :popover-open) { background: color-mix(in srgb, var(--board-muted) 12%, transparent); }
  .t-menu > [aria-current='page'] { background: color-mix(in srgb, var(--board-muted) 16%, transparent); font-weight: 600; }
  /* A count, or a word about the item, stands at its end. */
  :is(.t-menu, .t-popup) > :is(button, a) > .t-muted:last-child { margin-inline-start: auto; font-size: var(--t-s); font-weight: 400; }
  /* What follows a line in the menu stands at its foot. */
  .t-menu > hr { flex: 1 0 8px; margin: 0; border: 0; }
  .t-where { display: none; border-radius: 0; padding: 12px var(--board-gap, 16px); font-size: var(--t-l); font-weight: 650; }
  .t-where::after, .t-popup > [popovertarget]::after { content: ''; flex: none; width: 6px; height: 6px; border: solid currentColor; border-width: 0 1.7px 1.7px 0; transform: rotate(45deg) translate(-2px, -2px); }
  .t-popup > [popovertarget]::after { margin-inline-start: auto; transform: rotate(-45deg); }
  /* Rows of tabs: the first under the page's name, the second a switch in its content. */
  .t-tabs { display: flex; gap: 18px; overflow-x: auto; scrollbar-width: none; box-shadow: inset 0 -1px var(--board-border); }
  .t-tabs > :is(button, a) { flex: none; display: flex; align-items: center; gap: 6px; padding: 8px 0; cursor: pointer; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--board-muted); text-decoration: none; white-space: nowrap; }
  .t-tabs > :is([aria-current='page'], [aria-selected='true']) { border-color: var(--board-fg); color: var(--board-fg); font-weight: 600; }
  .t-switch { display: inline-flex; max-width: 100%; box-sizing: border-box; padding: 3px; overflow-x: auto; scrollbar-width: none; border-radius: var(--t-pill); background: color-mix(in srgb, var(--board-muted) 16%, var(--board-surface)); }
  .t-switch > :is(button, a) { flex: none; display: flex; align-items: center; padding: 4px 12px; cursor: pointer; border: 0; border-radius: var(--t-pill); background: none; color: var(--board-fg); text-decoration: none; white-space: nowrap; }
  .t-switch > :is([aria-current='page'], [aria-selected='true'], [aria-pressed='true'], [aria-checked='true']) { background: var(--t-raised); font-weight: 600; box-shadow: 0 0 0 1px var(--board-border); }
  .t-app :is(.t-menu, .t-tabs, .t-switch, .t-popup, .t-where) :focus-visible, .t-where:focus-visible { outline-offset: -2px; }
  /* What lies over the page: a menu at its button, one in it beside its item, a window with a form, and a short word. */
  .t-popup, .t-dialog, .t-notice { box-sizing: border-box; border: 1px solid var(--board-border); border-radius: calc(var(--t-radius) + 4px); background: var(--t-raised); color: var(--board-fg); box-shadow: var(--board-shadow); }
  .t-popup { min-width: 180px; max-width: min(300px, calc(100vw - 16px)); max-height: calc(100vh - 16px); padding: 5px; overflow-y: auto; }
  .t-popup > hr { margin: 5px 10px; border: 0; border-top: 1px solid var(--board-border); }
  .t-popup > .t-danger { color: var(--board-danger); }
  @supports (position-area: block-end) {
    .t-popup { inset: auto; margin: 4px 0; position-area: block-end span-inline-end; position-try-fallbacks: flip-inline, flip-block, flip-block flip-inline; }
    .t-popup .t-popup { margin: 0 4px; position-area: inline-end span-block-end; position-try-fallbacks: flip-inline, flip-block, flip-block flip-inline, block-end span-inline-end, block-start span-inline-end; }
  }
  .t-dialog { width: min(440px, calc(100vw - 32px)); max-height: calc(100vh - 32px); padding: 18px; overflow-y: auto; }
  .t-dialog[open], .t-dialog > form { display: grid; gap: 14px; }
  .t-dialog::backdrop { background: rgb(0 0 0 / 0.35); }
  .t-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
  .t-notice { position: fixed; inset: auto 0 16px; width: fit-content; max-width: calc(100vw - 32px); margin: 0 auto; padding: 8px 14px; }
  .t-notice:popover-open { display: flex; align-items: center; gap: 12px; }
  @media (min-width: 561px) { .t-menu > [data-page*='/']:not([data-near]) { display: none; } }
  @media (max-width: 560px) {
    .t-app:has(> .t-menu) { grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); }
    .t-where { display: flex; border-bottom: 1px solid var(--board-border); }
    .t-app > :is(main, .t-menu) { grid-area: 2 / 1; }
    .t-menu { border: 0; background: none; }
    .t-app:not([data-menu]) > .t-menu { display: none; }
    .t-app[data-menu] > main { visibility: hidden; }
    .t-app[data-menu] > .t-where::after { transform: rotate(-135deg) translate(-2px, -2px); }
    .t-dialog { width: 100vw; max-width: none; margin: auto 0 0; border-width: 1px 0 0; border-radius: calc(var(--t-radius) + 8px) calc(var(--t-radius) + 8px) 0 0; }
  }
  @media (pointer: coarse) {
    .t-where, :is(.t-menu, .t-popup, .t-tabs) > :is(button, a) { min-height: 44px; }
    .t-switch > :is(button, a) { min-height: 38px; }
  }
  /* </pages> */
  /* A finger: 44 pixels to touch, and 16 pixels of text in a field, below which a phone zooms in. */
  @media (pointer: coarse) {
    .t-button, .t-field { min-height: 44px; }
    .t-field { font-size: 16px; }
    button.t-check::after { content: ''; position: absolute; left: calc(50% - 22px); top: calc(50% - 22px); width: 44px; height: 44px; }
  }
  /* The view the board shows the tile in: at rest its cover leaves out what is only for the opened
     tile (t-detail); opened, the tile leaves out what only the cover says (t-cover). */
  :root[data-view='cover'] .t-detail, :root[data-view='open'] .t-cover { display: none !important; }
  /* A press on a free spot of the cover opens the tile: the pointer says so there. */
  :root[data-view='cover'] body { cursor: pointer; }
  :root[data-view='cover'] :is(input, textarea, select, [contenteditable]:not([contenteditable='false']), [data-no-open]) { cursor: auto; }
  :root[data-view='cover'], :root[data-view='cover'] body { overflow: hidden !important; }
  :root[data-view='cover'], :root[data-view='cover'] * { overscroll-behavior: auto !important; }
  /* A cover that stands still (standStill) is at once where its motion ends. */
  :root[data-still], :root[data-still] *, :root[data-still] *::before, :root[data-still] *::after {
    animation-duration: 0.001ms !important; animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important; scroll-behavior: auto !important;
  }
  :root[data-coming] { opacity: 0; color-scheme: light !important; }
}`;

  /**
   * The view the board shows this document in, from its address (`#view=cover` or `#view=open`), or
   * null where the board says none: then neither class hides anything. `#view=cover&still` is the
   * cover on a slow device, which stands still (standStill).
   */
  var viewSaid = /^#view=(?:(cover)(&still)?|(open))$/.exec(window.location.hash);
  var VIEW = viewSaid ? viewSaid[1] || viewSaid[3] : null;
  var STILL = Boolean(viewSaid && viewSaid[2]);

  // The browser's own, before standStill or the page puts another in their place.
  var askFrame = window.requestAnimationFrame.bind(window);
  var cancelFrame = window.cancelAnimationFrame.bind(window);

  var shell = window.parent;
  var shellOrigin = config.shellOrigin;
  var root = document.documentElement;

  /**
   * The language of the page the tile is on (`en` or `de`), as the hub got it from the frame's
   * address, and the page's locale for Intl, read here from that address (`locale=`, the pattern of
   * shell/src/tile/frame-address.ts, FRAME_LOCALE_PATTERN, in its canonical form; else the language). Fixed for the
   * frame's life (the board loads its frames again when the person switches). A document opened
   * without a language follows the browser: German if its language is, else English.
   */
  /** @type {{ lang: 'en' | 'de', locale: string }} */
  var LANG = (function () {
    /** @type {'en' | 'de'} */
    var lang;
    if (config.lang === 'en' || config.lang === 'de') lang = config.lang;
    else lang = /^de\b/i.test(String((typeof navigator !== 'undefined' && navigator.language) || '')) ? 'de' : 'en';
    /** @type {string} */
    var locale = lang;
    try {
      var given = /[?&]locale=([^&#]*)/.exec(String(window.location.search || ''));
      var tag = given ? decodeURIComponent(given[1] || '') : '';
      if (/^(en|de)(-[A-Za-z0-9]{1,8}){0,3}$/.test(tag) && tag.slice(0, 2) === lang) locale = Intl.getCanonicalLocales(tag)[0] || lang;
    } catch {
      // A tag of the right shape that is no locale (such as `en-a`): the language alone.
    }
    return { lang: lang, locale: locale };
  })();
  // The page's language, unless the page says its own.
  if (!root.getAttribute('lang')) root.setAttribute('lang', LANG.lang);

  /**
   * `updatedAt` is the version of `data` a board.update is based on; `by` and `byMe` say who changed
   * it last. Who is looking the widget is told only where it knows its people:
   * `people`, `me` and `marks` stay null everywhere else. `asks` stays null off a person's own board.
   * @type {{ data: unknown, updatedAt: string | null, by: BoardBy | null, byMe: boolean, theme: BoardThemeTokens, readOnly: boolean, initialized: boolean, people: ReadonlyArray<BoardPerson> | null, me: BoardPerson | null, marks: Readonly<Record<string, ReadonlyArray<BoardMark>>> | null, asks: ReadonlyArray<BoardAsk> | null, canAsk: boolean, canOpenGraph: boolean, actions: BoardActions | null, starts: ReadonlyArray<string> }}
   */
  var state = {
    data: undefined,
    updatedAt: null,
    by: null,
    byMe: false,
    theme: initialTheme(),
    readOnly: false,
    initialized: false,
    people: null,
    me: null,
    marks: null,
    asks: null,
    canAsk: false,
    canOpenGraph: false,
    actions: null,
    starts: [],
  };
  /** @type {Array<(data: unknown) => void>} */
  var dataListeners = [];
  /** @type {Array<(people: ReadonlyArray<BoardPerson> | null) => void>} */
  var peopleListeners = [];
  /** @type {Array<(marks: Readonly<Record<string, ReadonlyArray<BoardMark>>> | null, key: string | null) => void>} */
  var marksListeners = [];
  /** @type {Array<(asks: ReadonlyArray<BoardAsk> | null) => void>} */
  var asksListeners = [];
  /** @type {Array<(id: string) => void>} */
  var openNoteListeners = [];
  /** @type {Array<(actions: BoardActions | null) => void>} */
  var actionsListeners = [];
  /** @type {Map<number, { key: string | null, resolve: (marks: any) => void, reject: (error: Error) => void, timer: number }>} */
  var marking = new Map();
  /** @type {Array<(theme: BoardThemeTokens) => void>} */
  var themeListeners = [];
  /** @type {Map<number, { resolve: (value?: unknown) => void, reject: (error: Error) => void, timer: number, wait: (waiting: boolean) => void }>} */
  var pending = new Map();
  /**
   * The board.update calls without an outcome, oldest first; `made`: the value the next write takes
   * holds the change already.
   * @type {Array<{ fn: (data: unknown) => unknown, tries: number, made: boolean, resolve: (value: unknown) => void, reject: (error: unknown) => void }>}
   */
  var updates = [];
  /**
   * Their writes on the way, oldest first. Each holds what the ones before it hold, and more.
   * @type {Array<{ id: number, data: unknown, holds: typeof updates }>}
   */
  var sent = [];
  /** What the next write is made of: the value, and the stored version it all began with. @type {{ data: unknown, base: string | null } | null} */
  var top = null;
  /** What was stored when a write was refused, for the next try. @type {{ data: unknown, updatedAt: string | null } | null} */
  var newest = null;
  var making = false;
  /** A write was refused for newer data: nothing is made until every write on its way was answered, and a moment passed. */
  var halted = false;
  /** @type {Map<number, { resolve: (value: BoardQueryAnswer) => void, reject: (error: Error) => void, timer: number }>} */
  var queries = new Map();
  /** @type {Array<(value?: unknown) => void>} */
  var waitingForInit = [];
  var nextId = 1;
  /**
   * board.setData and board.update calls not settled yet: the board's
   * "the same data once more" waits for them, so that a widget hears of its data again only when
   * nothing of it is on its way; a write that ends with new data brings that data instead.
   */
  var writing = 0;
  var againWaiting = false;
  var errorReports = 0;
  var lastError = '';

  function initialTheme() {
    var set = config.theme;
    var dark = false;
    if (set.mode === 'dark') dark = true;
    else if (set.mode === 'auto') {
      try {
        dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      } catch (_) {
        dark = false;
      }
    }
    return dark ? set.dark : set.light;
  }

  /** @param {unknown} message */
  function post(message) {
    try {
      shell.postMessage(message, shellOrigin);
    } catch (_) {
      // Not embedded in the board: nothing to talk to.
    }
  }

  /** @param {BoardThemeTokens} theme */
  function applyTheme(theme) {
    CSS_VARIABLES.forEach(function (entry) {
      var value = theme[entry[1]];
      if (value !== undefined && value !== null) root.style.setProperty(entry[0], String(value) + entry[2]);
    });
    // Translucent tiles: the tile paints the translucent colour itself, so a
    // widget that paints its surface would paint it twice. board.theme.surface stays the solid colour.
    if (typeof theme.tileOpacity === 'number' && theme.tileOpacity < 1) root.style.setProperty('--board-surface', 'transparent');
    /* <pages> */
    // What lies over the page is never seen through.
    root.style.setProperty('--t-raised', theme.surface);
    /* </pages> */
    root.style.colorScheme = theme.mode === 'dark' ? 'dark' : 'light';
    // fontSize: widgets written with fixed pixel sizes scale too.
    var zoom = typeof theme.zoom === 'number' && theme.zoom >= 0.5 && theme.zoom <= 2 ? theme.zoom : 1;
    if (zoom === 1) root.style.removeProperty('zoom');
    else root.style.setProperty('zoom', String(zoom));
  }

  /**
   * Calls listeners; an exception in one is reported like any uncaught error and does not stop the others.
   * @template T
   * @param {Array<(value: T) => void>} listeners
   * @param {T} value
   */
  function notify(listeners, value) {
    listeners.slice().forEach(function (fn) {
      try {
        fn(value);
      } catch (error) {
        setTimeout(function () {
          throw error;
        });
      }
    });
  }

  /** @param {unknown} value */
  function byOf(value) {
    if (!value || typeof value !== 'object') return null;
    var by = /** @type {{ id?: unknown, name?: unknown }} */ (value);
    if (typeof by.id !== 'string' || typeof by.name !== 'string') return null;
    return Object.freeze({ id: by.id, name: by.name });
  }

  /**
   * One mark as the board sent it, frozen, or null when it is not one.
   * @param {unknown} value
   * @returns {BoardMark | null}
   */
  function markOf(value) {
    if (!value || typeof value !== 'object') return null;
    var mark = /** @type {{ by?: unknown, value?: unknown, at?: unknown }} */ (value);
    var by = byOf(mark.by);
    if (!by || typeof mark.at !== 'string') return null;
    var copy = mark.value === undefined ? null : JSON.parse(JSON.stringify(mark.value));
    return Object.freeze({ by: by, value: deepFreeze(copy), at: mark.at });
  }

  /**
   * @template T
   * @param {T} value
   * @returns {T}
   */
  function deepFreeze(value) {
    if (value && typeof value === 'object') {
      Object.keys(value).forEach(function (key) {
        deepFreeze(/** @type {Record<string, unknown>} */ (value)[key]);
      });
      Object.freeze(value);
    }
    return value;
  }

  /**
   * @param {unknown} list
   * @returns {ReadonlyArray<BoardMark>}
   */
  function marksListOf(list) {
    /** @type {BoardMark[]} */
    var out = [];
    if (Array.isArray(list)) {
      list.forEach(function (item) {
        var mark = markOf(item);
        if (mark) out.push(mark);
      });
    }
    return Object.freeze(out);
  }

  /**
   * The people, who of them is looking, and the marks, or nothing of them:
   * `value` null where the tile does not know its people. `quiet`: the listeners hear of it later.
   * @param {unknown} value
   * @param {boolean} [quiet]
   */
  function receivePeople(value, quiet) {
    // The listeners hear only what changed, so that nothing tells a tile when
    // something it is not given happened (a "no" against "not asked").
    var peopleBefore = JSON.stringify([state.people, state.me]);
    var marksBefore = JSON.stringify(state.marks);
    if (!value || typeof value !== 'object') {
      state.people = null;
      state.me = null;
      state.marks = null;
    } else {
      var given = /** @type {{ people?: unknown, me?: unknown, marks?: unknown }} */ (value);
      /** @type {BoardPerson[]} */
      var people = [];
      if (Array.isArray(given.people)) {
        given.people.forEach(function (item) {
          var person = byOf(item);
          if (!person) return;
          var owner = item && /** @type {{ owner?: unknown }} */ (item).owner === true;
          people.push(Object.freeze(owner ? { id: person.id, name: person.name, owner: /** @type {true} */ (true) } : { id: person.id, name: person.name }));
        });
      }
      state.people = Object.freeze(people);
      state.me =
        people.find(function (person) {
          return person.id === given.me;
        }) || null;
      /** @type {Record<string, ReadonlyArray<BoardMark>>} */
      var marks = {};
      if (given.marks && typeof given.marks === 'object' && !Array.isArray(given.marks)) {
        var all = /** @type {Record<string, unknown>} */ (given.marks);
        Object.keys(all).forEach(function (key) {
          var list = marksListOf(all[key]);
          if (list.length > 0) marks[key] = list;
        });
      }
      state.marks = Object.freeze(marks);
    }
    if (quiet) return;
    if (JSON.stringify([state.people, state.me]) !== peopleBefore) notify(peopleListeners, state.people);
    if (JSON.stringify(state.marks) !== marksBefore) notifyMarks(null);
  }

  /**
   * One key's marks as they are now.
   * @param {string} key
   * @param {unknown} list
   */
  function receiveMarks(key, list) {
    if (state.marks === null || typeof key !== 'string') return;
    var marks = marksListOf(list);
    if (JSON.stringify(marks) === JSON.stringify(state.marks[key] || [])) return;
    /** @type {Record<string, ReadonlyArray<BoardMark>>} */
    var next = {};
    var current = state.marks;
    Object.keys(current).forEach(function (k) {
      var kept = current[k];
      if (k !== key && kept) next[k] = kept;
    });
    if (marks.length > 0) next[key] = marks;
    state.marks = Object.freeze(next);
    notifyMarks(key);
  }

  /** @param {string | null} key */
  function notifyMarks(key) {
    marksListeners.slice().forEach(function (fn) {
      try {
        fn(state.marks, key);
      } catch (error) {
        setTimeout(function () {
          throw error;
        });
      }
    });
  }

  /**
   * Asks the board to set or clear a mark. The board takes it only right after
   * the person's own press on this tile, and only from a person the tile knows by name.
   * @param {string} who
   * @param {unknown} key one key, or (only to clear) a list of up to 500
   * @param {{ value?: unknown, clear?: 'mine' | 'all' }} change
   * @returns {Promise<any>}
   */
  function mark(who, key, change) {
    /** @param {string} message @param {string} code */
    var refuse = function (message, code) {
      var error = /** @type {Error & { code?: string }} */ (new Error(who + ': ' + message));
      error.code = code;
      return Promise.reject(error);
    };
    /** @param {unknown} k */
    var badKey = function (k) {
      return typeof k !== 'string' || k.length === 0 || Array.from(k).length > MARK_KEY_MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(k);
    };
    var keys = Array.isArray(key) && change.clear ? key : null;
    if (keys ? keys.length === 0 || keys.length > MARK_CLEAR_KEYS_MAX || keys.some(badKey) : badKey(key)) {
      return refuse('the key is text of 1 to ' + MARK_KEY_MAX_LENGTH + ' characters, such as a to-do\'s id (to clear, a list of at most ' + MARK_CLEAR_KEYS_MAX + ')', 'invalid_key');
    }
    /** @type {Record<string, unknown>} */
    var message = keys ? { type: 'board:mark', key: String(keys[0]), keys: keys.map(String) } : { type: 'board:mark', key: key };
    if (change.clear) message.clear = change.clear;
    else {
      var json;
      try {
        json = JSON.stringify(change.value === undefined ? true : change.value);
      } catch (_) {
        json = undefined;
      }
      if (json === undefined) return refuse('the value is not JSON', 'invalid_mark');
      if (new TextEncoder().encode(json).length > MARK_MAX_BYTES) return refuse('a mark holds at most ' + MARK_MAX_BYTES + ' bytes of JSON', 'mark_too_large');
      message.value = JSON.parse(json);
    }
    return whenInitialized().then(function () {
      if (state.people === null) return refuse('this tile does not know its people here', 'no_people');
      return new Promise(function (resolve, reject) {
        var id = nextId++;
        message.id = id;
        var timer = window.setTimeout(function () {
          marking.delete(id);
          var error = /** @type {Error & { code?: string }} */ (new Error(who + ': the board did not answer'));
          error.code = 'no_answer';
          reject(error);
        }, SET_DATA_TIMEOUT_MS);
        marking.set(id, { key: keys ? null : /** @type {string} */ (key), resolve: resolve, reject: reject, timer: timer });
        post(message);
      });
    });
  }

  /** Until when a cover that stands still is drawn at full speed, by performance.now. */
  var livelyUntil = 0;
  /** The page's calls of requestAnimationFrame that wait, by the number it got for each. @type {Map<number, { timer: number, frame: number, start: () => void }>} */
  var framesAsked = new Map();

  /** Something happened on a cover that stands still: what its scripts draw goes at full speed for a while. */
  function enliven() {
    livelyUntil = performance.now() + LIVELY_MS;
    framesAsked.forEach(function (asked) {
      if (!asked.frame) asked.start();
    });
  }

  /**
   * Keeps a cover still where every picture drawn costs a slow device much, and one dot that pulses all
   * day would keep it busy all day. The base ends what moves by CSS (`data-still`); here ends what moves
   * by the Web Animations API and in an SVG. What a script draws again and again (requestAnimationFrame,
   * a short setInterval) goes on once a second, so that a clock or a curve stays true, and at full speed
   * for a moment once the page has loaded, its data has changed or somebody pressed something in it.
   */
  function standStill() {
    root.setAttribute('data-still', '');
    enliven();
    window.addEventListener('pointerdown', enliven, true);
    window.addEventListener('keydown', enliven, true);

    var lastId = 0;
    var ranAt = -Infinity;
    window.requestAnimationFrame = function (run) {
      var id = ++lastId;
      var asked = {
        timer: 0,
        frame: 0,
        start: function () {
          window.clearTimeout(asked.timer);
          asked.frame = askFrame(function (at) {
            framesAsked.delete(id);
            ranAt = performance.now();
            run(at);
          });
        },
      };
      framesAsked.set(id, asked);
      var now = performance.now();
      if (now < livelyUntil || now - ranAt >= STILL_STEP_MS) asked.start();
      else asked.timer = window.setTimeout(asked.start, ranAt + STILL_STEP_MS - now);
      return id;
    };
    window.cancelAnimationFrame = function (id) {
      var asked = framesAsked.get(id);
      if (!asked) return;
      framesAsked.delete(id);
      window.clearTimeout(asked.timer);
      if (asked.frame) cancelFrame(asked.frame);
    };

    var repeat = window.setInterval;
    /** @type {any} */ (window).setInterval = function (/** @type {any} */ run, /** @type {any} */ ms) {
      var given = Array.prototype.slice.call(arguments, 2);
      // From half a step on it is no animation, and skipping would make it uneven.
      if (typeof run !== 'function' || Number(ms) >= STILL_STEP_MS / 2) return repeat.apply(window, /** @type {any} */ (arguments));
      var ran = -Infinity;
      return repeat(function () {
        var now = performance.now();
        if (now >= livelyUntil && now - ran < STILL_STEP_MS) return;
        ran = now;
        run.apply(window, given);
      }, ms);
    };

    var animate = Element.prototype.animate;
    Element.prototype.animate = function () {
      var animation = animate.apply(this, /** @type {any} */ (arguments));
      var timing = animation.effect && animation.effect.getComputedTiming();
      if (timing && timing.endTime === Infinity) animation.pause();
      else animation.finish();
      return animation;
    };

    /** The SVGs whose own animations were stopped. @type {WeakSet<SVGSVGElement>} */
    var stopped = new WeakSet();
    new MutationObserver(function () {
      document.querySelectorAll('animate, animateMotion, animateTransform').forEach(function (moving) {
        var svg = /** @type {SVGElement} */ (moving).ownerSVGElement;
        while (svg && svg.ownerSVGElement) svg = svg.ownerSVGElement;
        if (!svg || stopped.has(svg)) return;
        stopped.add(svg);
        // An hour on, what moves once has arrived.
        svg.setCurrentTime(3600);
        svg.pauseAnimations();
      });
    }).observe(root, { subtree: true, childList: true });
  }

  /**
   * The data and who changed it last; listeners run once `board.by` and `board.byMe` are current.
   * @param {{ data?: unknown, updatedAt?: unknown, by?: unknown, byMe?: unknown, again?: unknown }} message
   */
  function receiveData(message) {
    var updatedAt = typeof message.updatedAt === 'string' ? message.updatedAt : null;
    // The board's "the same data once more": the listeners hear of the data they have,
    // which stays as it is, its version (a board.update's base) too.
    if (message.again === true && state.data !== undefined && updatedAt === state.updatedAt) return hearAgain();
    // The same version again (it came back on two ways): nothing changed.
    if (state.data !== undefined && updatedAt !== null && updatedAt === state.updatedAt) return;
    if (STILL) enliven();
    state.data = message.data === undefined ? null : message.data;
    state.updatedAt = updatedAt;
    state.by = byOf(message.by);
    state.byMe = message.byMe === true && state.by !== null;
    againWaiting = false;
    notify(dataListeners, state.data);
  }

  /** The onData listeners once more with the data the widget has, once no write of it is on its way. */
  function hearAgain() {
    if (writing > 0) {
      againWaiting = true;
      return;
    }
    againWaiting = false;
    notify(dataListeners, state.data);
  }

  /**
   * Counts a write while it is on its way.
   * @template T
   * @param {() => Promise<T>} start
   * @returns {Promise<T>}
   */
  function written(start) {
    writing++;
    var done = function () {
      writing--;
      if (writing === 0 && againWaiting) hearAgain();
    };
    var promise = start();
    promise.then(done, done);
    return promise;
  }

  /** Resolves once the shell has sent board:init. */
  function whenInitialized() {
    if (state.initialized) return Promise.resolve();
    return new Promise(function (resolve) {
      waitingForInit.push(resolve);
    });
  }

  /** @param {unknown} css The CSS of the board's look for its tiles; an older board says none, and the tile keeps what it has. */
  function receiveLook(css) {
    if (typeof css === 'string' && css !== look.textContent) look.textContent = css;
  }

  /**
   * The look's fonts, as bytes: the policy lets a tile load none. One that cannot be made is left
   * out, and the next font of the stack shows.
   * @param {unknown} fonts
   */
  function receiveFonts(fonts) {
    if (!Array.isArray(fonts)) return;
    fonts.forEach(function (font) {
      var key = font.family + ' ' + font.weight;
      if (fontsMade[key]) return;
      try {
        document.fonts.add(new FontFace(font.family, font.data, { weight: font.weight }));
        fontsMade[key] = true;
      } catch (_) {
        // No such font here.
      }
    });
  }

  /** @param {unknown} theme */
  function receiveTheme(theme) {
    if (!theme || typeof theme !== 'object') return;
    state.theme = /** @type {BoardThemeTokens} */ (theme);
    applyTheme(state.theme);
    notify(themeListeners, state.theme);
  }

  /**
   * Calls `fn` from here on, until what it returns is called.
   * @param {string} who @param {any[]} list @param {any} fn
   */
  function hear(who, list, fn) {
    if (typeof fn !== 'function') throw new TypeError(who + ' expects a function');
    list.push(fn);
    return function () {
      var index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    };
  }

  /**
   * The value as JSON goes through the board, or an error that says why it cannot.
   * @param {string} who
   * @param {unknown} value
   * @returns {{ data: unknown } | { error: Error }}
   */
  function jsonValue(who, value) {
    var json;
    try {
      json = JSON.stringify(value);
    } catch (error) {
      return { error: new TypeError(who + ': value is not JSON-serializable: ' + String(error)) };
    }
    if (json === undefined) return { error: new TypeError(who + ': value is not JSON-serializable') };
    if (new TextEncoder().encode(json).length > MAX_DATA_BYTES) return { error: new RangeError(who + ': data is larger than 1 MB') };
    return { data: JSON.parse(json) };
  }

  /**
   * Sends one write to the shell. With `base` (an updatedAt, or null for "nothing stored"), the
   * board stores it only when that is still the stored version; otherwise it rejects with
   * `changed` set and the current data.
   * `after`: the write whose data this one was made of, while its answer is not there: the board
   * stores this one on top of it, or in its place. While the board says that a write waits for the
   * hub, no time runs out.
   * @param {string} who
   * @param {number} id
   * @param {unknown} data
   * @param {string | null} [base]
   * @param {number} [after]
   */
  function send(who, id, data, base, after) {
    return new Promise(function (resolve, reject) {
      /** @param {boolean} waiting */
      function wait(waiting) {
        window.clearTimeout(request.timer);
        if (waiting) return;
        request.timer = window.setTimeout(function () {
          pending.delete(id);
          reject(new Error(who + ': the board did not answer'));
        }, SET_DATA_TIMEOUT_MS);
      }
      var request = { resolve: resolve, reject: reject, timer: 0, wait: wait };
      wait(false);
      pending.set(id, request);
      /** @type {Record<string, unknown>} */
      var message = { type: 'board:set-data', id: id, data: data };
      if (base !== undefined) message.base = base;
      if (after !== undefined) message.after = after;
      post(message);
    });
  }

  /** @param {unknown} value */
  function setData(value) {
    if (state.readOnly) return Promise.reject(new Error('board.setData: this widget is read-only here'));
    var checked = jsonValue('board.setData', value);
    if ('error' in checked) return Promise.reject(checked.error);
    var data = checked.data;
    return written(function () {
      return send('board.setData', nextId++, data);
    }).then(function () {});
  }

  /**
   * Stores what `fn` makes of the current data. When someone else changed the data meanwhile, it
   * calls `fn` again with the newer data and tries again, UPDATE_TRIES times in all.
   * `fn` gets a copy, so a careless `fn` cannot change board.data. Resolves with the
   * stored value.
   *
   * Changes made while an earlier one is on its way are made of its value and sent at once, so that
   * they keep their order, never compete with each other, and none is lost while the hub cannot be
   * reached: the board keeps the newest, which holds them all.
   * @param {(data: unknown) => unknown} fn
   */
  function update(fn) {
    if (typeof fn !== 'function') return Promise.reject(new TypeError('board.update expects a function'));
    if (state.readOnly) return Promise.reject(new Error('board.update: this widget is read-only here'));
    return written(function () {
      return new Promise(function (resolve, reject) {
        updates.push({ fn: fn, tries: 1, made: false, resolve: resolve, reject: reject });
        whenInitialized().then(make);
      });
    });
  }

  /** Makes the value of every change that no write holds yet, one after the other, and sends it. */
  function make() {
    if (making || halted) return;
    var next = updates.find(function (one) {
      return !one.made;
    });
    if (!next) return;
    if (state.readOnly) return drop(updates, new Error('board.update: this widget is read-only here'));
    var one = next;
    if (!top) {
      var from = newest || state;
      top = { data: from.data, base: from.updatedAt };
      newest = null;
    }
    var on = top;
    making = true;
    Promise.resolve()
      .then(function () {
        return one.fn(on.data === null || on.data === undefined ? null : JSON.parse(JSON.stringify(on.data)));
      })
      .then(function (value) {
        var checked = jsonValue('board.update', value);
        if ('error' in checked) throw checked.error;
        // A write was refused meanwhile: every change is made again, of the newer data.
        if (top !== on) return;
        on.data = checked.data;
        one.made = true;
        if (updates.every(function (u) { return u.made; })) sendMade(on);
      })
      .catch(function (error) {
        if (top !== on) return;
        drop([one], error);
        // The ones before it are made, and maybe still to be sent.
        if (updates.every(function (u) { return u.made; })) sendMade(on);
      })
      .then(function () {
        making = false;
        make();
      });
  }

  /**
   * One write of every change without an outcome.
   * @param {{ data: unknown, base: string | null }} on
   */
  function sendMade(on) {
    var last = sent[sent.length - 1];
    var holds = last ? last.holds : [];
    if (updates.every(function (one) { return holds.indexOf(one) >= 0; })) return;
    var write = { id: nextId++, data: on.data, holds: updates.slice() };
    sent.push(write);
    send('board.update', write.id, write.data, on.base, last && last.id).then(
      function (updatedAt) {
        var at = sent.indexOf(write);
        if (at < 0) return;
        // What it holds is stored, also what an earlier write would have.
        sent = sent.slice(at + 1);
        updates = updates.filter(function (one) {
          return write.holds.indexOf(one) < 0;
        });
        write.holds.forEach(function (one) {
          one.resolve(write.data);
        });
        newest = null;
        if (top && typeof updatedAt === 'string') top.base = updatedAt;
        if (!updates.length) top = null;
        if (halted) answered();
      },
      function (error) {
        var at = sent.indexOf(write);
        if (at < 0) return;
        sent.splice(at, 1);
        if (error.changed) {
          newest = error.changed;
          halted = true;
          top = null;
          return answered();
        }
        // Only what no other write on its way holds is lost with it.
        drop(
          write.holds.filter(function (one) {
            return !sent.some(function (other) {
              return other.holds.indexOf(one) >= 0;
            });
          }),
          error,
        );
        if (halted) return answered();
        var before = sent[sent.length - 1];
        // The newest one failed: the next is made of the one before it, or of what is stored.
        if (at === sent.length) again(before ? { data: before.data, base: on.base } : null, before ? before.holds : []);
      },
    );
  }

  /** After a write refused for newer data: once no other is on its way, the changes left are tried again. */
  function answered() {
    if (sent.length) return;
    var tries = 0;
    updates.forEach(function (one) {
      if (one.tries >= UPDATE_TRIES) {
        drop([one], new Error('board.update: the data kept changing while this change was saved; it was tried ' + UPDATE_TRIES + ' times'));
      } else tries = Math.max(tries, one.tries++);
    });
    window.setTimeout(function () {
      halted = false;
      again(null, []);
    }, Math.random() * UPDATE_BACKOFF_MS * tries);
  }

  /**
   * Goes on from `value`, which holds the changes in `holds`; null is what is stored now.
   * @param {typeof top} value
   * @param {typeof updates} holds
   */
  function again(value, holds) {
    top = value;
    updates.forEach(function (one) {
      one.made = holds.indexOf(one) >= 0;
    });
    make();
  }

  /**
   * Ends changes that are not stored.
   * @param {typeof updates} list
   * @param {unknown} error
   */
  function drop(list, error) {
    updates = updates.filter(function (one) {
      return list.indexOf(one) < 0;
    });
    list.forEach(function (one) {
      one.reject(error);
    });
  }

  /**
   * One of the widget's named queries: `name` from its widget.json, and the
   * values of $1, $2, ... A Date becomes its ISO time. Resolves with { columns, rows, more, asOf,
   * stale }; `stale` is true when the workspace could not be reached and this is the last answer
   * the board kept, from `asOf`. For everyone but the owner, where the workspace sleeps,
   * `asOf` is to the quarter of an hour and `stale` is left out: a widget
   * reads it as false. Rejects with an Error whose `code` says why (unknown_query,
   * invalid_params, no_database, sql_error, timeout, too_large, too_many_queries, ...).
   * @param {string} name
   * @param {unknown[]} [params]
   * @returns {Promise<BoardQueryAnswer>}
   */
  function query(name, params) {
    if (typeof name !== 'string' || !name) return Promise.reject(new TypeError('board.query expects the name of a query from widget.json'));
    var list = params === undefined ? [] : params;
    if (!Array.isArray(list)) return Promise.reject(new TypeError('board.query: params must be a list of values for $1, $2, ...'));
    /** @type {Array<string | number | boolean | null>} */
    var values = [];
    for (var i = 0; i < list.length; i++) {
      var value = list[i];
      if (value instanceof Date) value = value.toISOString();
      if (value === undefined) value = null;
      if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        return Promise.reject(new TypeError('board.query: $' + (i + 1) + ' must be text, a number, a date, true, false or null'));
      }
      values.push(/** @type {string | number | boolean | null} */ (value));
    }
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      var timer = window.setTimeout(function () {
        queries.delete(id);
        var error = /** @type {Error & { code?: string }} */ (new Error('board.query: the board did not answer'));
        error.code = 'no_answer';
        reject(error);
      }, QUERY_TIMEOUT_MS);
      queries.set(id, { resolve: resolve, reject: reject, timer: timer });
      post({ type: 'board:query', id: id, name: name, params: values });
    });
  }

  // --------------------------------------------------- what the tile's buttons do
  // board.run: one of the actions in widget.json, done by the tile's script at a service on the internet. board.start: the
  // tile's own refresh or a job. The board takes both only of the tile's owner, on their own board, and what changes
  // something only after their press in the tile; board.actions and board.canStart say what goes here.
  /** An action ends within 10 seconds, after at most 5 behind another one; past this the board did not answer. */
  var RUN_TIMEOUT_MS = 30000;
  /** @type {Map<number, { what: string, resolve: (answer: any) => void, reject: (error: Error) => void, timer: number }>} */
  var running = new Map();

  /**
   * @param {string} what
   * @param {string} message
   * @param {string} code
   */
  function refusal(what, message, code) {
    var error = /** @type {Error & { code?: string }} */ (new Error(what + ': ' + message));
    error.code = code;
    return error;
  }

  /**
   * Sends the board `message` and gives its answer, or refuses with an Error whose `code` says why.
   * @param {string} what
   * @param {object} message
   */
  function askBoard(what, message) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      running.set(id, { what: what, resolve: resolve, reject: reject, timer: 0 });
      waitFor(id);
      post(Object.assign({ id: id }, message));
    });
  }

  /** @param {number} id */
  function waitFor(id) {
    var one = running.get(id);
    if (!one) return;
    window.clearTimeout(one.timer);
    one.timer = window.setTimeout(function () {
      ran({ id: id, ok: false, error: 'the board did not answer', code: 'no_answer' });
    }, RUN_TIMEOUT_MS);
  }

  /**
   * Has one of the actions of widget.json done: its name, and its values by name; a Date becomes its ISO time. Resolves
   * with what the tile's script printed, or null. One that only reads waits while nobody looks at the tile. Rejects with an
   * Error whose `code` says why: not_allowed, workspace_away, no_press, action_failed, too_slow, ...
   * @param {string} name
   * @param {Record<string, unknown>} [input]
   * @returns {Promise<any>}
   */
  function run(name, input) {
    if (typeof name !== 'string' || !name) return Promise.reject(new TypeError('board.run expects the name of an action from widget.json'));
    var given = input === undefined || input === null ? {} : input;
    if (typeof given !== 'object' || Array.isArray(given)) return Promise.reject(new TypeError('board.run: the values of an action come by name, such as { percent: 40 }'));
    /** @type {Record<string, string | number | boolean | null>} */
    var values = {};
    var names = Object.keys(given);
    for (var i = 0; i < names.length; i++) {
      var key = /** @type {string} */ (names[i]);
      var value = given[key];
      if (value === undefined) continue;
      if (value instanceof Date) value = value.toISOString();
      if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        return Promise.reject(new TypeError('board.run: ' + key + ' must be text, a number, a date, true, false or null'));
      }
      values[key] = value;
    }
    return askBoard('board.run', { type: 'board:run', name: name, input: values });
  }

  /**
   * Starts the tile's own refresh (`refresh`), or opens the board's window that starts one of its jobs (`job:<name>`), right
   * after the person's press in the tile. Resolves once it goes on, or the window is open; what comes of it comes with the data.
   * @param {string} what
   * @returns {Promise<void>}
   */
  function start(what) {
    if (typeof what !== 'string' || !what) return Promise.reject(new TypeError("board.start expects 'refresh' or 'job:<name>' of widget.json"));
    return askBoard('board.start', { type: 'board:start', what: what });
  }

  /** The board answered board.run or board.start. @param {Record<string, any>} message */
  function ran(message) {
    var one = running.get(message.id);
    if (!one) return;
    running.delete(message.id);
    window.clearTimeout(one.timer);
    if (message.ok) one.resolve(message.type === 'board:run-result' ? message.answer : undefined);
    else one.reject(refusal(one.what, message.error ? String(message.error) : 'it did not work', typeof message.code === 'string' ? message.code : 'failed'));
  }

  /**
   * @param {string} message
   * @param {string | undefined} stack
   */
  function reportError(message, stack) {
    var key = message + '\n' + (stack || '');
    if (key === lastError || errorReports >= MAX_ERROR_REPORTS) return;
    lastError = key;
    errorReports++;
    post({ type: 'board:error', message: String(message).slice(0, 2000), stack: String(stack || '').slice(0, 8000) });
  }

  /**
   * Returns the viewer-sealed address of a picture kept for this
   * widget under `key`, for use in `<img src>`, or null if none is kept under that key.
   * @param {string} key
   * @returns {string | null}
   */
  function picture(key) {
    if (typeof key !== 'string' || !config.pictures || !Object.prototype.hasOwnProperty.call(config.pictures, key)) return null;
    var url = config.pictures[key];
    return typeof url === 'string' ? url : null;
  }

  // ------------------------------------------------------------ Now
  // board.setNow: the tile says what is current, in up to three short lines with a time window, and
  // the board shows those whose window is open in Now, under the tile's name, for the person looking.
  // A call replaces the tile's lines; an empty list clears them. The board checks them (count,
  // length, times) and refuses lines that are not lines; where it takes none (a page, a public link,
  // a preview) the call resolves all the same.
  /** @type {Map<number, { who: string, resolve: () => void, reject: (error: Error) => void, timer: number }>} */
  var saying = new Map();

  /** @param {unknown} time */
  function timeText(time) {
    return time instanceof Date ? (Number.isNaN(time.getTime()) ? 'Invalid Date' : time.toISOString()) : time;
  }

  /**
   * A line's `due` as a day: a Date is the day it is for the person looking.
   * @param {unknown} day
   */
  function dayText(day) {
    if (!(day instanceof Date)) return day;
    if (Number.isNaN(day.getTime())) return 'Invalid Date';
    /** @param {number} n @param {number} width */
    var padded = function (n, width) {
      return String(n).padStart(width, '0');
    };
    return padded(day.getFullYear(), 4) + '-' + padded(day.getMonth() + 1, 2) + '-' + padded(day.getDate(), 2);
  }

  /**
   * @param {ReadonlyArray<BoardNowLine>} lines
   * @returns {Promise<void>}
   */
  function setNow(lines) {
    if (!Array.isArray(lines)) return Promise.reject(new TypeError('board.setNow expects a list of { text, from, until }; an empty list clears the lines'));
    /** @type {Array<Record<string, unknown>>} */
    var sent = lines.map(function (line) {
      if (!line || typeof line !== 'object') return /** @type {Record<string, unknown>} */ ({ text: line });
      /** @type {Record<string, unknown>} */
      var copy = { text: line.text, until: timeText(line.until) };
      if (line.from !== undefined && line.from !== null) copy.from = timeText(line.from);
      if (line.due !== undefined && line.due !== null) copy.due = dayText(line.due);
      if (line.done !== undefined && line.done !== null) copy.done = line.done;
      return copy;
    });
    return tellBoard('board.setNow', { type: 'board:now', lines: sent });
  }

  /**
   * Sends the board a message that it answers with `ok`, or with why not.
   * @param {string} who
   * @param {Record<string, unknown>} message
   * @returns {Promise<any>}
   */
  function tellBoard(who, message) {
    return whenInitialized().then(function () {
      return new Promise(function (resolve, reject) {
        var id = nextId++;
        var timer = window.setTimeout(function () {
          saying.delete(id);
          reject(new Error(who + ': the board did not answer'));
        }, SET_DATA_TIMEOUT_MS);
        saying.set(id, { who: who, resolve: function () { resolve(undefined); }, reject: reject, timer: timer });
        message.id = id;
        post(message);
      });
    });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== shell || event.origin !== shellOrigin) return;
    var message = event.data;
    if (!message || typeof message !== 'object' || !/^board:(now|ask|graph)-result$/.test(message.type)) return;
    var asked = saying.get(message.id);
    if (!asked) return;
    saying.delete(message.id);
    window.clearTimeout(asked.timer);
    if (message.ok) return asked.resolve();
    asked.reject(refusal(asked.who, message.error ? String(message.error) : 'the board refused it', message.code));
  });

  /** @param {string} who @param {string} why @param {unknown} code */
  function refusal(who, why, code) {
    var error = /** @type {Error & { code?: string }} */ (new Error(who + ': ' + why));
    error.code = typeof code === 'string' ? code : 'failed';
    return error;
  }

  /**
   * The tile's open questions as the board tells them, and whether the person looking may ask here.
   * @param {any} given
   */
  function receiveAsks(given) {
    state.asks = given && Array.isArray(given.asks) ? deepFreeze(JSON.parse(JSON.stringify(given.asks))) : null;
    state.canAsk = state.asks !== null && given.can === true;
  }

  /**
   * Opens the board's own window with a question filled in, only right after the person's own press on
   * this tile. It resolves once the window is open, or a line at the tile offers it (in the first seconds
   * after they opened the tile): whether they then ask anyone is theirs, and `board.asks` holds the
   * question when they did.
   * @param {any} request
   */
  function ask(request) {
    var copy = request && typeof request.text === 'string' ? JSON.parse(JSON.stringify(request)) : null;
    if (!copy) return Promise.reject(refusal('board.ask', 'expects { text, answers, need, until, change }', 'invalid_ask'));
    return whenInitialized().then(function () {
      if (state.asks === null) throw refusal('board.ask', 'nobody can be asked from here', 'not_here');
      return tellBoard('board.ask', { type: 'board:ask', request: copy });
    });
  }

  /**
   * Shows the notes in this tile's data in the board's own graph, in the tile's place, with the note
   * `id` in the middle or all of them; only right after the person's own press on this tile. There the
   * notes stand beside what the person's assistants know, of which the tile learns nothing.
   * @param {string | null} [id]
   * @returns {Promise<void>}
   */
  function openGraph(id) {
    return tellBoard('board.openGraph', { type: 'board:graph', note: typeof id === 'string' ? id : null });
  }

  /* <pages> */
  // ---- pages of an opened tile
  //
  // One word joins them all: `data-page`, a path such as `body/trends/sleep`. On a button or a link it says where a press
  // goes, on anything else for which page it is shown: that one and every one below it. The menu, the tabs and the switch
  // are such buttons in a `.t-menu`, `.t-tabs` or `.t-switch`, and which of them is the current one is said here. The page
  // is kept for the frame's life. At rest a tile has none, and without a `.t-app` a tile's `data-page` is its own.

  var NAVS = ['.t-app > .t-menu', '.t-app .t-tabs', '.t-app .t-switch'];
  /** @type {string | null} */
  var page = null;
  /** The page last seen below each path, and how far down each page was. @type {Record<string, string>} */
  var lastBelow = Object.create(null);
  /** @type {Record<string, number>} */
  var scrolled = Object.create(null);
  /** @type {Array<(page: string) => void>} */
  var pageListeners = [];

  /** @param {Element} element */
  var pathOf = function (element) {
    return element.getAttribute('data-page') || '';
  };
  /** @param {string} path @param {string} above */
  var isIn = function (path, above) {
    return path === above || path.indexOf(above + '/') === 0;
  };
  /** @param {Element} element */
  var isPress = function (element) {
    return element.matches('button, a');
  };
  /** The buttons of the menu, the tabs and the switches. @returns {Element[]} */
  var navButtons = function () {
    return Array.from(document.querySelectorAll(NAVS.map(function (nav) { return nav + ' > [data-page]'; }).join(', ')));
  };

  /** The page that a path leads to: an item with others below it leads to the one last seen there, else to the first. @param {string} path */
  function leadsTo(path) {
    var paths = navButtons().map(pathOf);
    for (;;) {
      var below = paths.filter(function (other) { return other !== path && isIn(other, path); });
      if (!below.length) return path;
      var last = lastBelow[path];
      path = last && isIn(last, path) && last !== path ? last : /** @type {string} */ (below[0]);
      if (path === last) return path;
    }
  }

  /** Shows what belongs to the page, and marks its buttons. */
  function drawPage() {
    if (page === null) return;
    var here = page;
    /** Whether that changed anything. @param {Element} element @param {string} name @param {string | null} value */
    var set = function (element, name, value) {
      if (element.getAttribute(name) === value) return false;
      if (value === null) element.removeAttribute(name);
      else element.setAttribute(name, value);
      return true;
    };
    document.querySelectorAll('.t-app [data-page]').forEach(function (element) {
      if (!isPress(element)) set(element, 'hidden', isIn(here, pathOf(element)) ? null : '');
    });
    document.querySelectorAll(NAVS.join(', ')).forEach(function (nav) {
      /** @type {Element | null} */
      var current = null;
      Array.from(nav.children).forEach(function (button) {
        if (!button.hasAttribute('data-page')) return;
        var path = pathOf(button);
        if (isIn(here, path) && (!current || path.length > pathOf(current).length)) current = button;
        set(button, 'data-near', path.split('/')[0] === here.split('/')[0] ? '' : null);
      });
      var isNew = false;
      Array.from(nav.children).forEach(function (button) {
        if (button.hasAttribute('data-page') && set(button, 'aria-current', button === current ? 'page' : null) && button === current) isNew = true;
      });
      if (!current) return;
      if (nav.matches('.t-menu')) return nameWhere(nav, current);
      // A row of tabs that is wider than the page shows the current one. Only the row moves, never the page.
      var row = nav.getBoundingClientRect();
      var tab = /** @type {Element} */ (current).getBoundingClientRect();
      if (isNew && (tab.left < row.left || tab.right > row.right)) nav.scrollLeft += tab.left - row.left - (row.width - tab.width) / 2;
    });
  }

  /** On a phone the menu is a list behind the name of where one is. @param {Element} menu @param {Element} current */
  function nameWhere(menu, current) {
    var app = menu.parentElement;
    if (!app || !app.matches('.t-app')) return;
    var where = app.querySelector(':scope > .t-where');
    if (!where) {
      where = document.createElement('button');
      where.className = 't-where';
      where.setAttribute('type', 'button');
      where.setAttribute('aria-expanded', 'false');
      app.prepend(where);
    }
    var words = Array.from(current.childNodes)
      .filter(function (node) { return !(node instanceof Element) || !node.matches('svg, .t-muted'); })
      .map(function (node) { return node.textContent; })
      .join('')
      .trim();
    if (where.textContent !== words) where.textContent = words;
  }

  /** @param {Element | null} app @param {boolean} [open] */
  function openMenu(app, open) {
    var where = app && app.querySelector(':scope > .t-where');
    if (!app || !where) return;
    app.toggleAttribute('data-menu', open);
    where.setAttribute('aria-expanded', String(app.hasAttribute('data-menu')));
  }

  /** @param {string} path */
  function go(path) {
    if (VIEW === 'cover') return;
    var next = leadsTo(String(path));
    var main = document.querySelector('.t-app > main');
    if (main && page !== null) scrolled[page] = main.scrollTop;
    var isNew = next !== page;
    page = next;
    for (var at = next.lastIndexOf('/'); at > 0; at = next.lastIndexOf('/', at - 1)) lastBelow[next.slice(0, at)] = next;
    document.querySelectorAll('.t-app[data-menu]').forEach(function (app) { openMenu(app, false); });
    drawPage();
    if (!isNew) return;
    notify(pageListeners, next);
    if (main) main.scrollTop = scrolled[next] || 0;
  }

  /** The first item is where a tile begins: of its menu, which it may draw only once it has its data, or of its tabs. */
  function startPages() {
    if (VIEW === 'cover') return;
    if (page !== null) return drawPage();
    var first = document.querySelector('.t-app > .t-menu') ? document.querySelector('.t-app > .t-menu > [data-page]') : navButtons()[0];
    if (first) go(pathOf(first));
  }

  if (VIEW !== 'cover') {
    var drawing = false;
    var watchPages = function () {
      startPages();
      new MutationObserver(function (records) {
        if (drawing || !document.querySelector('.t-app') || !records.some(function (record) { return Array.from(record.addedNodes).some(function (node) { return node instanceof Element; }); })) return;
        drawing = true;
        // Before the browser draws, so that what a tile adds is never seen on the wrong page.
        Promise.resolve().then(function () {
          drawing = false;
          startPages();
        });
      }).observe(document.body, { childList: true, subtree: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchPages, { once: true });
    else watchPages();
    document.addEventListener('click', function (event) {
      var target = event.target instanceof Element ? event.target.closest('button, a') : null;
      if (!target || event.defaultPrevented) return;
      if (target.matches('.t-where')) return openMenu(target.parentElement);
      if (target.hasAttribute('data-page') && document.querySelector('.t-app')) {
        event.preventDefault();
        go(pathOf(target));
      }
    });
    document.addEventListener('keydown', function (event) {
      var app = event.key === 'Escape' && !event.defaultPrevented ? document.querySelector('.t-app[data-menu]') : null;
      if (app) openMenu(app, false);
    });
  }

  // ---- menus at a button
  //
  // `<button popovertarget="more">` and `<div popover id="more" class="t-popup">` are the browser's: it opens the menu,
  // places it and closes it. Here a choice closes it, the arrow keys go through it, and a mouse opens a menu in it.

  /** @param {Element | null} item @returns {HTMLElement | null} */
  var menuOf = function (item) {
    var id = item && item.getAttribute('popovertarget');
    var menu = id ? document.getElementById(id) : null;
    return menu && menu.matches('.t-popup') ? menu : null;
  };
  /** @param {EventTarget | null} target */
  var itemAt = function (target) {
    var item = target instanceof Element ? target.closest('button, a') : null;
    return item && item.parentElement && item.parentElement.matches('.t-popup') ? item : null;
  };
  /** @param {Element} popup @returns {HTMLElement[]} */
  var itemsOf = function (popup) {
    return /** @type {HTMLElement[]} */ (Array.from(popup.children)).filter(function (item) {
      return item.matches('button:not(:disabled), a') && item.getClientRects().length > 0;
    });
  };
  /** @param {Element} popup @param {Element | null} [but] */
  var closeIn = function (popup, but) {
    popup.querySelectorAll('.t-popup:popover-open').forEach(function (open) {
      if (open !== but && !(but && open.contains(but))) /** @type {HTMLElement} */ (open).hidePopover();
    });
  };
  /** @type {HTMLElement | null} */
  var openedByMouse = null;
  var hovering = 0;

  document.addEventListener('click', function (event) {
    var item = itemAt(event.target);
    var menu = menuOf(item);
    // The mouse on it opened it already: the browser would close it again.
    if (menu && menu === openedByMouse && menu.matches(':popover-open')) event.preventDefault();
  }, true);
  document.addEventListener('click', function (event) {
    var item = itemAt(event.target);
    if (!item || menuOf(item)) return;
    for (var popup = item.closest('.t-popup'); popup; popup = popup.parentElement && popup.parentElement.closest('.t-popup')) {
      if (popup.matches(':popover-open')) /** @type {HTMLElement} */ (popup).hidePopover();
    }
  });
  document.addEventListener('pointerover', function (event) {
    var item = event.pointerType === 'mouse' ? itemAt(event.target) : null;
    if (!item) return;
    clearTimeout(hovering);
    // A moment, in which a mouse on its way into the open menu may cross the next item.
    hovering = window.setTimeout(function () {
      var popup = /** @type {Element} */ (item).parentElement;
      var menu = menuOf(item);
      if (!popup || !popup.matches(':popover-open')) return;
      closeIn(popup, menu);
      if (!menu || menu.matches(':popover-open')) return;
      openedByMouse = menu;
      /** @type {{ showPopover(options?: { source: Element }): void }} */ (/** @type {unknown} */ (menu)).showPopover({ source: /** @type {Element} */ (item) });
    }, 140);
  });
  // The browser gives the keyboard back to the button of the first menu, not to the item of one in it.
  document.addEventListener('beforetoggle', function (event) {
    var popup = event.target;
    if (!(popup instanceof HTMLElement) || !popup.matches('.t-popup .t-popup:popover-open') || !popup.contains(document.activeElement)) return;
    var item = Array.from(document.querySelectorAll('.t-popup > [popovertarget]')).find(function (one) { return menuOf(one) === popup; });
    if (item) /** @type {HTMLElement} */ (item).focus();
  }, true);
  document.addEventListener('toggle', function (event) {
    var popup = event.target;
    if (!(popup instanceof HTMLElement) || !popup.matches('.t-popup')) return;
    if (!popup.matches(':popover-open')) {
      if (popup === openedByMouse) openedByMouse = null;
    } else if (popup !== openedByMouse && !popup.contains(document.activeElement)) {
      var first = itemsOf(popup)[0];
      if (first) first.focus({ preventScroll: true });
    }
  }, true);
  document.addEventListener('keydown', function (event) {
    var item = itemAt(event.target);
    var popup = item && item.parentElement;
    if (!item || !popup || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    var items = itemsOf(popup);
    var at = items.indexOf(/** @type {HTMLElement} */ (item));
    var key = event.key;
    var next =
      key === 'ArrowDown' ? items[(at + 1) % items.length] : key === 'ArrowUp' ? items[(at + items.length - 1) % items.length] : key === 'Home' ? items[0] : key === 'End' ? items[items.length - 1] : null;
    if (next) {
      closeIn(popup);
      next.focus();
    } else if (key === 'ArrowRight' && menuOf(item)) {
      openedByMouse = null;
      var beside = /** @type {HTMLElement} */ (menuOf(item));
      if (!beside.matches(':popover-open')) /** @type {HTMLElement} */ (item).click();
      // At once, not when the browser says that it is open: the next key may be there before.
      (itemsOf(beside)[0] || /** @type {HTMLElement} */ (item)).focus({ preventScroll: true });
    } else if (key === 'ArrowLeft' && popup.parentElement && popup.parentElement.closest('.t-popup')) {
      popup.hidePopover();
    } else return;
    event.preventDefault();
  });

  // ---- a short word at the foot of the tile

  var NOTICE_MS = 6000;
  /** @type {HTMLElement | null} */
  var notice = null;
  var noticeTimer = 0;

  /**
   * Says something for a few seconds, over everything else; another one takes its place.
   * @param {string} text
   * @param {{ label: string, run: () => void }} [action] what a person may do about it, such as undo it
   */
  function say(text, action) {
    if (!notice) {
      notice = document.createElement('div');
      notice.className = 't-notice';
      notice.setAttribute('role', 'status');
      notice.setAttribute('popover', 'manual');
      notice.addEventListener('pointerenter', function () { clearTimeout(noticeTimer); });
      notice.addEventListener('pointerleave', hideSoon);
    }
    var said = notice;
    if (!said.isConnected) document.body.append(said);
    // Over a dialog that opened since: what is shown last lies on top.
    if (said.matches(':popover-open')) said.hidePopover();
    said.showPopover();
    said.textContent = String(text);
    if (action && typeof action.run === 'function') {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 't-button';
      button.textContent = String(action.label);
      button.addEventListener('click', function () {
        said.hidePopover();
        action.run();
      });
      said.append(button);
    }
    hideSoon();
  }
  function hideSoon() {
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(function () {
      if (notice && notice.matches(':popover-open')) notice.hidePopover();
    }, NOTICE_MS);
  }
  /* </pages> */

  /** @type {BoardSdk} */
  var board = Object.freeze({
    get name() {
      return config.name;
    },
    get lang() {
      return LANG.lang;
    },
    get locale() {
      return LANG.locale;
    },
    get data() {
      return state.data;
    },
    get readOnly() {
      return state.readOnly;
    },
    get by() {
      return state.by;
    },
    get byMe() {
      return state.byMe;
    },
    get theme() {
      return state.theme;
    },
    get people() {
      return state.people;
    },
    get me() {
      return state.me;
    },
    get marks() {
      return state.marks;
    },
    get asks() {
      return state.asks;
    },
    get canAsk() {
      return state.canAsk;
    },
    get canOpenGraph() {
      return state.canOpenGraph;
    },
    get actions() {
      return state.actions;
    },
    /** @param {(data: unknown) => void} fn */
    onData: function (fn) {
      var off = hear('board.onData', dataListeners, fn);
      if (state.data !== undefined) notify([fn], state.data);
      return off;
    },
    setData: setData,
    update: update,
    query: query,
    run: run,
    /** @param {(actions: BoardActions | null) => void} fn */
    onActions: function (fn) {
      var off = hear('board.onActions', actionsListeners, fn);
      if (state.initialized) notify([fn], state.actions);
      return off;
    },
    start: start,
    /** @param {string} what */
    canStart: function (what) {
      return state.starts.indexOf(what) >= 0;
    },
    picture: picture,
    fitRows: fitRows,
    /** @param {(people: ReadonlyArray<BoardPerson> | null) => void} fn */
    onPeople: function (fn) {
      var off = hear('board.onPeople', peopleListeners, fn);
      if (state.initialized) notify([fn], state.people);
      return off;
    },
    /** @param {(marks: Readonly<Record<string, ReadonlyArray<BoardMark>>> | null, key: string | null) => void} fn */
    onMarks: function (fn) {
      var off = hear('board.onMarks', marksListeners, fn);
      if (state.initialized) notify([function () { fn(state.marks, null); }], null);
      return off;
    },
    /** @param {string} key @param {unknown} [value] */
    setMark: function (key, value) {
      return mark('board.setMark', key, { value: value });
    },
    /** @param {string | string[]} key one key, or a list of them cleared as one change */
    clearMark: function (key) {
      return mark('board.clearMark', key, { clear: 'mine' });
    },
    /** @param {string | string[]} key one key, or a list of them cleared as one change (the owner's) */
    clearMarks: function (key) {
      return mark('board.clearMarks', key, { clear: 'all' });
    },
    ask: ask,
    /** @param {(asks: ReadonlyArray<BoardAsk> | null) => void} fn */
    onAsks: function (fn) {
      var off = hear('board.onAsks', asksListeners, fn);
      if (state.initialized) notify([fn], state.asks);
      return off;
    },
    openGraph: openGraph,
    /** @param {(id: string) => void} fn */
    onOpenNote: function (fn) {
      return hear('board.onOpenNote', openNoteListeners, fn);
    },
    setNow: setNow,
    /* <pages> */
    get page() {
      return page;
    },
    go: go,
    /** @param {(page: string) => void} fn */
    onPage: function (fn) {
      var off = hear('board.onPage', pageListeners, fn);
      if (page !== null) notify([fn], page);
      return off;
    },
    notice: say,
    /* </pages> */
    /** @param {(theme: BoardThemeTokens) => void} fn */
    onTheme: function (fn) {
      var off = hear('board.onTheme', themeListeners, fn);
      notify([fn], state.theme);
      return off;
    },
  });

  Object.defineProperty(window, 'board', { value: board, writable: false, enumerable: true, configurable: false });
  // The base goes first into the head, so that its layer is the first one named, the lowest.
  var base = document.createElement('style');
  base.setAttribute('data-board-base', '');
  base.textContent = BASE_CSS;
  var head = document.head || root;
  head.insertBefore(base, head.firstChild);
  // The look's own rules after it, in the same layer.
  var look = document.createElement('style');
  look.setAttribute('data-board-look', '');
  look.textContent = config.look || '';
  head.insertBefore(look, base.nextSibling);
  /** @type {Record<string, boolean>} */
  var fontsMade = {};
  // Before the tile's own page is parsed, so that nothing of the other view is ever painted.
  if (VIEW) root.setAttribute('data-view', VIEW);
  if (STILL) standStill();
  if (shell !== window) root.dataset.coming = '';
  applyTheme(state.theme);

  window.addEventListener('message', function (event) {
    if (event.source !== shell || event.origin !== shellOrigin) return;
    var message = event.data;
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') return;
    switch (message.type) {
      case 'board:init':
        if (state.initialized) return;
        state.initialized = true;
        state.readOnly = message.readOnly === true;
        if (state.readOnly) root.setAttribute('data-read-only', '');
        receiveLook(message.look);
        receiveTheme(message.theme);
        // Given only where the tile knows its people; listeners hear it after the data.
        if (message.people && typeof message.people === 'object') receivePeople(message.people, true);
        // The tile's open questions, only on a board of the person's; listeners hear of them after the data too.
        receiveAsks(message.asks);
        state.canOpenGraph = message.graph === true;
        state.actions = message.actions || null;
        state.starts = Array.isArray(message.starts) ? message.starts : [];
        receiveData(message);
        notify(peopleListeners, state.people);
        notifyMarks(null);
        notify(asksListeners, state.asks);
        notify(actionsListeners, state.actions);
        waitingForInit.splice(0).forEach(function (resolve) {
          resolve();
        });
        delete root.dataset.coming;
        watchEmpty();
        if (VIEW === 'cover' || message.fit) watchExtent();
        // By script: as a CSS animation it came a tenth of a second later in Safari's engine.
        if (!STILL && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) document.body.animate({ opacity: [0, 1] }, { duration: 160, easing: 'ease-out' });
        break;
      case 'board:people':
        if (state.initialized) receivePeople(message.people);
        break;
      case 'board:asks':
        if (state.initialized && state.asks !== null) {
          receiveAsks(message.asks);
          notify(asksListeners, state.asks);
        }
        break;
      case 'board:open-note':
        notify(openNoteListeners, message.note);
        break;
      case 'board:marks':
        if (state.initialized) receiveMarks(message.key, message.marks);
        break;
      case 'board:mark-result': {
        var asking = marking.get(message.id);
        if (!asking) return;
        marking.delete(message.id);
        window.clearTimeout(asking.timer);
        if (message.ok) {
          if (asking.key !== null) {
            receiveMarks(asking.key, message.marks);
            asking.resolve(marksListOf(message.marks));
            break;
          }
          // Several keys at once: each one's marks after it.
          /** @type {Record<string, ReadonlyArray<BoardMark>>} */
          var byKey = {};
          var given = message.keys && typeof message.keys === 'object' ? /** @type {Record<string, unknown>} */ (message.keys) : {};
          Object.keys(given).forEach(function (k) {
            receiveMarks(k, given[k]);
            byKey[k] = marksListOf(given[k]);
          });
          asking.resolve(Object.freeze(byKey));
          break;
        }
        var markRefused = /** @type {Error & { code?: string }} */ (new Error(message.error ? String(message.error) : 'the mark was not set'));
        markRefused.code = typeof message.code === 'string' ? message.code : 'mark_failed';
        asking.reject(markRefused);
        break;
      }
      case 'board:data':
        if (state.initialized) receiveData(message);
        break;
      case 'board:theme':
        receiveLook(message.look);
        receiveTheme(message.theme);
        fitAll();
        // Said before its data: that takes long, and it shows itself without.
        delete root.dataset.coming;
        break;
      case 'board:fonts':
        receiveFonts(message.fonts);
        break;
      case 'board:query-result': {
        var asked = queries.get(message.id);
        if (!asked) return;
        queries.delete(message.id);
        window.clearTimeout(asked.timer);
        if (message.ok && message.result && typeof message.result === 'object') {
          asked.resolve(/** @type {BoardQueryAnswer} */ (message.result));
          break;
        }
        var refused = /** @type {Error & { code?: string }} */ (new Error(message.error ? String(message.error) : 'board.query failed'));
        refused.code = typeof message.code === 'string' ? message.code : 'query_failed';
        asked.reject(refused);
        break;
      }
      case 'board:actions':
        state.actions = message.actions;
        if (state.initialized) notify(actionsListeners, state.actions);
        break;
      case 'board:run-waits':
        // While nobody looks at the tile the answer takes as long as that.
        if (message.waiting !== true) waitFor(message.id);
        else if (running.has(message.id)) window.clearTimeout(/** @type {{ timer: number }} */ (running.get(message.id)).timer);
        break;
      case 'board:run-result':
      case 'board:start-result':
        ran(message);
        break;
      case 'board:set-data-waits': {
        var held = pending.get(message.id);
        if (held) held.wait(message.waiting === true);
        break;
      }
      case 'board:set-data-result': {
        var request = pending.get(message.id);
        if (!request) return;
        pending.delete(message.id);
        window.clearTimeout(request.timer);
        if (message.ok) {
          request.resolve(message.updatedAt);
          break;
        }
        var failure = /** @type {Error & { changed?: { data: unknown, updatedAt: string | null } }} */ (
          new Error(message.error ? String(message.error) : 'board.setData failed')
        );
        // Someone else changed the data meanwhile: board.update tries again on what is stored now.
        if (message.code === 'changed') {
          failure.changed = { data: message.data === undefined ? null : message.data, updatedAt: typeof message.updatedAt === 'string' ? message.updatedAt : null };
        }
        request.reject(failure);
        break;
      }
    }
  });

  /**
   * Whether the page says it has nothing to show: `is-empty` on its body, which it sets where it draws
   * its empty state. Told to the board once its first data was handled (after the listeners that ran
   * on it, and what they started at once), then at every change; the board shows such a tile
   * collapsed. Never measured: the same at every size.
   */
  function watchEmpty() {
    /** @type {boolean | null} */
    var said = null;
    var tell = function () {
      var empty = !!document.body && document.body.classList.contains('is-empty');
      if (empty === said) return;
      said = empty;
      post({ type: 'board:empty', empty: empty });
    };
    setTimeout(function () {
      tell();
      if (document.body) new MutationObserver(tell).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }, 0);
  }

  /** The most elements one measure of the cover looks at; past them the whole frame counts as drawn. */
  var EXTENT_MOST_ELEMENTS = 3000;
  /** At most four reports of the band a second; the last one wins. */
  var EXTENT_GAP_MS = 250;
  /** A frame up to this high shows a tile's form of one line (`@media (max-height: 100px)`). */
  var LINE_MOST = 100;
  /** Elements that are drawn as themselves; the measure does not look into them. */
  /** @type {Record<string, true>} */
  var DRAWN = { img: true, svg: true, canvas: true, video: true, input: true, select: true, textarea: true, button: true, progress: true, meter: true, iframe: true, object: true, embed: true };

  /**
   * The alpha of a computed colour: 0 for transparent, else what its rgba() or `/ a` says, else 1.
   * @param {string} color
   */
  function alphaOf(color) {
    if (!color || color === 'transparent') return 0;
    var slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
    if (slash) return parseFloat(slash[1] || '1') / (slash[2] ? 100 : 1);
    var rgba = /^rgba\(([^)]*)\)$/.exec(color);
    if (rgba) return parseFloat((rgba[1] || '').split(',')[3] || '1');
    return 1;
  }

  /**
   * Whether an element paints something of its own: a background, a border or a shadow.
   * @param {CSSStyleDeclaration} style
   */
  function paints(style) {
    if (style.backgroundImage !== 'none' || alphaOf(style.backgroundColor) > 0 || style.boxShadow !== 'none') return true;
    var sides = ['Top', 'Right', 'Bottom', 'Left'];
    for (var i = 0; i < sides.length; i++) {
      var side = /** @type {Record<string, string>} */ (/** @type {unknown} */ (style));
      if (parseFloat(side['border' + sides[i] + 'Width'] || '0') > 0 && side['border' + sides[i] + 'Style'] !== 'none' && side['border' + sides[i] + 'Style'] !== 'hidden' && alphaOf(side['border' + sides[i] + 'Color'] || '') > 0) return true;
    }
    return false;
  }

  /**
   * The band of the cover in which something is drawn, in the frame's pixels, and whether drawn content
   * runs below the frame outside a box of the page's own that scrolls (`more`): text, what is drawn as
   * itself (images, controls, charts) and elements with a background, border or shadow of their own
   * (not html or body), each clipped by the ancestors that clip it and capped at the frame. Hidden
   * subtrees do not count. With `t-fill` on the body, or past EXTENT_MOST_ELEMENTS, the whole frame.
   * In a frame of one line `cut` says that the page has no form that fits it: something it draws is cut
   * off at the foot, or it draws nothing; also with `t-fill`. Null while the frame has no height (a
   * collapsed tile).
   * @returns {{ top: number, bottom: number, more: boolean, cut: boolean } | null}
   */
  function measureExtent() {
    var height = window.innerHeight;
    var oneLine = height <= LINE_MOST;
    var width = window.innerWidth;
    var body = document.body;
    if (!body || !(height > 0)) return null;
    if (body.classList.contains('t-fill') && !oneLine) return { top: 0, bottom: height, more: false, cut: false };
    var top = Infinity;
    var bottom = -Infinity;
    var more = false;
    var cut = false;
    var count = 0;
    var whole = false;
    /**
     * In a frame of one line: whether a line of text, or what is drawn as itself, ends lower than what
     * can be seen of it. What a clamp or a box of one line hides below itself was made to be hidden.
     * @param {{ top: number, bottom: number }} rect
     * @param {{ bottom: number }} clip
     */
    var tellCut = function (rect, clip) {
      var low = Math.min(clip.bottom, height);
      if (rect.bottom > low + 3 && (rect.top < low - 3 || low > height - 12)) cut = true;
    };
    var range = document.createRange();
    /**
     * @param {{ left: number, top: number, right: number, bottom: number }} rect
     * @param {{ left: number, top: number, right: number, bottom: number }} clip
     * @param {boolean} scrolls
     */
    var add = function (rect, clip, scrolls) {
      var l = Math.max(rect.left, clip.left, 0);
      var r = Math.min(rect.right, clip.right, width);
      var t = Math.max(rect.top, clip.top);
      var b = Math.min(rect.bottom, clip.bottom);
      if (r <= l || b <= t) return;
      if (b > height + 0.5 && !scrolls) more = true;
      t = Math.max(t, 0);
      b = Math.min(b, height);
      if (b <= t) return;
      if (t < top) top = t;
      if (b > bottom) bottom = b;
    };
    /**
     * @param {Element} element
     * @param {{ left: number, top: number, right: number, bottom: number }} clip
     * @param {boolean} scrolls
     * @param {boolean} shown
     * @param {number} line its line height, in the frame's pixels
     */
    var walk = function (element, clip, scrolls, shown, line) {
      for (var child = element.firstChild; child && !whole; child = child.nextSibling) {
        if (child.nodeType === 3) {
          if (!shown || !/\S/.test(/** @type {Text} */ (child).data)) continue;
          range.selectNodeContents(child);
          // A text's lines, as high as their line boxes: its glyphs and the room the line gives them.
          var lines = range.getClientRects();
          if (lines.length === 0) continue;
          var first = lines[0];
          var last = lines[lines.length - 1];
          var span = range.getBoundingClientRect();
          if (oneLine) for (var i = 0; i < lines.length; i++) tellCut(/** @type {DOMRect} */ (lines[i]), clip);
          var above = first ? Math.max(0, (line - first.height) / 2) : 0;
          var below = last ? Math.max(0, (line - last.height) / 2) : 0;
          add({ left: span.left, right: span.right, top: span.top - above, bottom: span.bottom + below }, clip, scrolls);
          continue;
        }
        if (child.nodeType !== 1) continue;
        if (++count > EXTENT_MOST_ELEMENTS) {
          whole = true;
          return;
        }
        var node = /** @type {Element} */ (child);
        var style = window.getComputedStyle(node);
        if (style.display === 'none' || parseFloat(style.opacity) === 0 || style.getPropertyValue('content-visibility') === 'hidden') continue;
        var visible = style.visibility === 'visible';
        var rect = style.display === 'contents' ? null : node.getBoundingClientRect();
        var drawn = DRAWN[node.localName] === true;
        if (rect && visible && (drawn || paints(style))) add(rect, clip, scrolls);
        if (oneLine && rect && visible && drawn && rect.height > 0) tellCut(rect, clip);
        if (drawn) continue;
        var inner = clip;
        var innerScrolls = scrolls;
        if (rect && (style.overflowX !== 'visible' || style.overflowY !== 'visible')) {
          inner = { left: Math.max(clip.left, rect.left), top: Math.max(clip.top, rect.top), right: Math.min(clip.right, rect.right), bottom: Math.min(clip.bottom, rect.bottom) };
          if (/^(auto|scroll|overlay)$/.test(style.overflowY)) innerScrolls = true;
        }
        walk(node, inner, innerScrolls, visible, lineOf(style));
      }
    };
    var bodyStyle = window.getComputedStyle(body);
    var zoom = zoomOf(bodyStyle);
    /** @param {CSSStyleDeclaration} style */
    var lineOf = function (style) {
      var size = parseFloat(style.lineHeight);
      return (Number.isFinite(size) ? size : (parseFloat(style.fontSize) || 0) * 1.2) * zoom;
    };
    // The root and the body clip at the frame anyway (the base keeps the cover from scrolling): what
    // runs past it is what `more` tells.
    walk(body, { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity }, false, bodyStyle.visibility === 'visible', lineOf(bodyStyle));
    if (whole) return { top: 0, bottom: height, more: false, cut: oneLine };
    cut = cut || (oneLine && more);
    var padTop = (parseFloat(bodyStyle.paddingTop) || 0) * zoom;
    var padBottom = (parseFloat(bodyStyle.paddingBottom) || 0) * zoom;
    if (top === Infinity) return { top: 0, bottom: Math.min(height, Math.ceil(padTop + padBottom)), more: more, cut: oneLine };
    return { top: Math.max(0, Math.floor(top - padTop)), bottom: Math.min(height, Math.ceil(bottom + padBottom)), more: more, cut: cut };
  }

  /**
   * Lengths of the page's styles are in its own pixels, which the board's font size zooms (the root's
   * zoom); a box on the screen is measured in the frame's.
   * @param {CSSStyleDeclaration} bodyStyle
   */
  function zoomOf(bodyStyle) {
    return (parseFloat(window.getComputedStyle(root).getPropertyValue('zoom')) || 1) * (parseFloat(bodyStyle.getPropertyValue('zoom')) || 1);
  }

  /**
   * Rows board.fitRows shows where nothing can be measured, as in a tile folded to its bar, and at most
   * on a phone, where the board shows a tile as high as its content.
   */
  var ROWS_UNSEEN = 3;
  var ROWS_PHONE = 5;
  /** What fills each list of board.fitRows again. @type {Map<Element, () => void>} */
  var fitted = new Map();

  /**
   * Whether what the page shows runs past its lower padding, or past a part of it that scrolls or cuts.
   * @param {Element} list
   */
  function runsOver(list) {
    var body = document.body;
    var style = window.getComputedStyle(body);
    var end = root.clientHeight - ((parseFloat(style.paddingBottom) || 0) + (parseFloat(style.marginBottom) || 0)) * zoomOf(style) + 1;
    for (var part = /** @type {Element | null} */ (list); part && part !== body; part = part.parentElement) {
      if (part.scrollHeight > part.clientHeight + 1 && window.getComputedStyle(part).overflowY !== 'visible') return true;
    }
    return Array.from(body.children).some(function (child) {
      var box = child.getBoundingClientRect();
      return box.height > 0 && box.bottom > end && !/^(absolute|fixed)$/.test(window.getComputedStyle(child).position);
    });
  }

  /**
   * Fills a list on the cover with as many rows as the tile has room for, at least one, and again
   * when the tile, the text's size or its font changes. `left` hears how many items are left out.
   * @param {Element} list
   * @param {ReadonlyArray<any>} items
   * @param {(item: any, index: number) => Element} row
   * @param {(n: number) => void} [left]
   */
  function fitRows(list, items, row, left) {
    if (!(list instanceof Element) || !Array.isArray(items) || typeof row !== 'function') {
      throw new TypeError('board.fitRows expects an element, a list and a function');
    }
    /** @type {Element[]} */
    var rows = [];
    var shown = 0;
    /** @param {number} n */
    var show = function (n) {
      for (; shown < n; shown++) list.append(rows[shown] || (rows[shown] = row(items[shown], shown)));
      while (shown > n) /** @type {Element} */ (rows[--shown]).remove();
      if (left) left(items.length - shown);
    };
    var fit = function () {
      if (!root.clientHeight || !list.getClientRects().length) return;
      var most = window.matchMedia('(pointer: coarse) and (max-width: 480px)').matches ? Math.min(items.length, ROWS_PHONE) : items.length;
      if (shown > most) show(most);
      while (shown > 1 && runsOver(list)) show(shown - 1);
      while (shown < most) {
        show(shown + 1);
        if (!runsOver(list)) continue;
        show(shown - 1);
        break;
      }
    };
    if (!fitted.size) {
      window.addEventListener('resize', fitAll);
      if (document.fonts) document.fonts.addEventListener('loadingdone', fitAll);
    }
    fitted.set(list, fit);
    list.replaceChildren();
    show(Math.min(items.length, ROWS_UNSEEN));
    fit();
    // Once more when the page has drawn the rest of its cover.
    Promise.resolve().then(function () {
      if (fitted.get(list) === fit) fit();
    });
  }

  function fitAll() {
    fitted.forEach(function (fit) {
      fit();
    });
  }

  /**
   * Tells the board where on the cover something is drawn (`board:extent`), so that on a phone it shows
   * that band of the frame, whose own size never changes. After the first data was handled, when the
   * fonts are there, and after every change that may move something: a size, the page's elements, a
   * picture or a font that arrived. One measure an animation frame (or a tenth of a second where the
   * browser draws no frames for this one), a report only when the band moved by a pixel or `more`
   * changed, at most four a second. Nothing while the frame has no height.
   */
  function watchExtent() {
    /** @type {{ top: number, bottom: number, more: boolean, cut: boolean } | null} */
    var said = null;
    /** @type {{ top: number, bottom: number, more: boolean, cut: boolean } | null} */
    var waiting = null;
    var sentAt = 0;
    var sendTimer = 0;
    var asked = false;
    var frame = 0;
    var fallback = 0;
    var send = function () {
      var wait = sentAt + EXTENT_GAP_MS - Date.now();
      if (wait > 0) {
        if (!sendTimer) {
          sendTimer = window.setTimeout(function () {
            sendTimer = 0;
            send();
          }, wait);
        }
        return;
      }
      if (!waiting) return;
      said = waiting;
      waiting = null;
      sentAt = Date.now();
      post({ type: 'board:extent', top: said.top, bottom: said.bottom, more: said.more, cut: said.cut });
    };
    var measure = function () {
      if (!asked) return;
      asked = false;
      if (frame) cancelFrame(frame);
      window.clearTimeout(fallback);
      var extent = measureExtent();
      if (!extent) return;
      var same = said !== null && Math.abs(extent.top - said.top) < 1 && Math.abs(extent.bottom - said.bottom) < 1 && extent.more === said.more && extent.cut === said.cut;
      waiting = same ? null : extent;
      if (waiting) send();
    };
    var ask = function () {
      if (asked) return;
      asked = true;
      frame = askFrame(measure);
      fallback = window.setTimeout(measure, 100);
    };
    setTimeout(function () {
      ask();
      var body = document.body;
      if (body) new MutationObserver(ask).observe(body, { subtree: true, childList: true, characterData: true, attributes: true });
      if (typeof ResizeObserver === 'function') {
        var sizes = new ResizeObserver(ask);
        sizes.observe(root);
        if (body) sizes.observe(body);
      }
      window.addEventListener('resize', ask);
      // A picture that arrived; load does not bubble, so it is caught on its way down.
      document.addEventListener('load', ask, true);
      var fonts = document.fonts;
      if (fonts) {
        fonts.ready.then(ask, function () {});
        fonts.addEventListener('loadingdone', ask);
      }
    }, 0);
  }

  window.addEventListener('error', function (event) {
    var error = event.error;
    reportError(event.message || (error && error.message) || 'Error', error && error.stack);
  });

  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    var message = reason instanceof Error ? reason.message : 'Unhandled promise rejection: ' + String(reason);
    reportError(message, reason instanceof Error ? reason.stack : undefined);
  });

  // Links: a click on an http or https link never navigates this frame. The
  // shell opens the address in a new tab, and only while the click still counts as the user's.
  // Links within this document (#section) keep working; other schemes are left alone.
  /** @param {MouseEvent} event */
  function onLinkClick(event) {
    if (event.button !== 0 && event.button !== 1) return;
    var target = /** @type {Element | null} */ (event.target instanceof Element ? event.target : null);
    var anchor = target && target.closest('a[href], area[href]');
    if (!anchor) return;
    // An SVG link's href is an object with the address in baseVal.
    var raw = /** @type {{ href: string | { baseVal: string } }} */ (/** @type {unknown} */ (anchor)).href;
    var href = typeof raw === 'string' ? raw : raw && raw.baseVal;
    if (!href) return;
    var url;
    try {
      url = new URL(href, document.baseURI);
    } catch (_) {
      return;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    var here = new URL(window.location.href);
    if (url.origin === here.origin && url.pathname === here.pathname && url.search === here.search && url.hash) return;
    event.preventDefault();
    // A relative link points into the widget origin, which has nothing to open.
    if (url.origin === here.origin) return;
    post({ type: 'board:open-link', url: url.href });
  }
  window.addEventListener('click', onLinkClick, true);
  window.addEventListener('auxclick', onLinkClick, true);

  // The board's own keys while the keyboard is in the tile, which the board does not see there:
  // Escape, and Cmd+K for the chat. The tile's own use of the key wins, so the board hears of it only
  // once the page's own listeners are through: not when one of them stopped it (`preventDefault`,
  // `stopPropagation`), nor when Escape closed or changed anything here (a dialog, a field, the page).
  // Only the key's name is told, never anything typed.
  window.addEventListener('keydown', function (event) {
    var escape = event.key === 'Escape';
    if (!escape && !(event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k')) return;
    if (!event.isTrusted || event.repeat || event.isComposing) return;
    var at = /** @type {HTMLInputElement | null} */ (event.composedPath()[0] instanceof Element ? event.composedPath()[0] : null);
    if (!escape && at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName))) return;
    var layer = null;
    try {
      layer = document.fullscreenElement || document.querySelector(':modal, :popover-open');
    } catch (_) {
      layer = document.querySelector('dialog[open]');
    }
    if (escape && layer) return;
    var focused = document.activeElement;
    var value = at && at.value;
    var changed = false;
    /** @param {MutationRecord[]} records */
    var look = function (records) {
      // An attribute set to what it was (`hidden` on what is hidden already) is no change.
      changed = changed || records.some(function (record) {
        return record.type !== 'attributes' || /** @type {Element} */ (record.target).getAttribute(record.attributeName || '') !== record.oldValue;
      });
    };
    var observer = new MutationObserver(look);
    if (escape) observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true });
    var through = false;
    // Added now, it comes after every listener of the page's own.
    window.addEventListener('keydown', function () {
      through = !event.defaultPrevented;
      if (through && !escape) event.preventDefault();
    }, { once: true });
    setTimeout(function () {
      look(observer.takeRecords());
      observer.disconnect();
      if (!through || changed || (escape && (event.defaultPrevented || document.activeElement !== focused || (at && at.value !== value)))) return;
      post({ type: 'board:key', key: escape ? 'Escape' : 'Meta+K' });
    }, 0);
  }, true);

  // A file dragged over a tile that takes none itself is for the board, which lays its own drop field
  // over the tile. A tile that handles the drag, or has a field for files, keeps it, and so does a
  // picture dragged within a page, which comes with its HTML. Nothing of the file is told: the board
  // has it once it is dropped there.
  window.addEventListener('dragover', function (event) {
    var types = event.dataTransfer ? event.dataTransfer.types : [];
    if (!event.defaultPrevented && types.indexOf('Files') >= 0 && types.indexOf('text/html') < 0 && !document.querySelector('input[type=file]')) post({ type: 'board:file-drag' });
  });

  // A press on a free spot of the tile at rest (its cover view, whether or not the page marks
  // t-cover or t-detail) asks the board to open the tile. A spot is free when it is
  // nothing to use: no control, nothing marked `data-no-open`, and no element the page's scripts
  // listen to for presses. Those listeners are told by the one place they all go through,
  // addEventListener, which the base sees before the page's scripts run; a listener on the
  // document or its body serves every spot, so it does not count, and its author marks what it
  // handles. The board opens only what a person pressed, in a frame under their pointer.
  if (VIEW === 'cover') {
    /** Elements with a press listener of the page's own. @type {WeakSet<Element>} */
    var pressable = new WeakSet();
    /** @type {Record<string, true>} */
    var PRESSES = { click: true, dblclick: true, mousedown: true, mouseup: true, pointerdown: true, pointerup: true, touchstart: true, touchend: true };
    var listen = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (PRESSES[type] && this instanceof Element && this !== root && this !== document.body) pressable.add(this);
      return listen.call(this, type, listener, options);
    };
    var TO_USE =
      'a[href], area[href], button, input, select, textarea, label, summary, audio[controls], video[controls], [contenteditable]:not([contenteditable="false"]), [tabindex], [onclick], [data-no-open], ' +
      ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'slider', 'spinbutton', 'textbox', 'searchbox', 'combobox', 'treeitem']
        .map(function (role) {
          return '[role="' + role + '"]';
        })
        .join(', ');
    /** @param {Element} element */
    var toUse = function (element) {
      if (element.closest(TO_USE)) return true;
      for (var at = /** @type {Element | null} */ (element); at && at !== root && at !== document.body; at = at.parentElement) {
        var handlers = /** @type {HTMLElement} */ (at);
        if (pressable.has(at) || typeof handlers.onclick === 'function' || typeof handlers.onmousedown === 'function' || typeof handlers.onpointerdown === 'function' || typeof handlers.ontouchstart === 'function') return true;
      }
      return false;
    };
    window.addEventListener('click', function (event) {
      if (!event.isTrusted || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      var target = event.target instanceof Element ? event.target : null;
      var selection = window.getSelection();
      if (!target || toUse(target) || (selection && !selection.isCollapsed)) return;
      // After the page's own listeners, which may take the press for themselves.
      setTimeout(function () {
        if (!event.defaultPrevented) post({ type: 'board:open' });
      }, 0);
    });
    // Safari on a phone sends a click only where an element on the way up from the spot listens for
    // one; a listener on the window does not count, and a pointer cursor alone does not either
    // (measured on an iPhone: with one on the body the click comes, and the frame takes the focus as
    // the board asks). So the page's root and its body each get a listener that does nothing.
    var nothing = function () {};
    var givePress = function () {
      listen.call(root, 'click', nothing);
      if (document.body) listen.call(document.body, 'click', nothing);
    };
    if (document.body) givePress();
    else listen.call(document, 'DOMContentLoaded', givePress);
  }

  // The widget tried to load or contact something the sandbox forbids (for example fetch).
  document.addEventListener('securitypolicyviolation', function (event) {
    reportError(
      'Blocked by the widget sandbox: ' + event.effectiveDirective + ' ' + (event.blockedURI || ''),
      undefined,
    );
  });

  // Say hello once the document's own scripts have registered their listeners.
  var readyAttempts = 0;
  function sayReady() {
    if (state.initialized) return;
    post({ type: 'board:ready' });
    if (++readyAttempts < 4) setTimeout(sayReady, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sayReady, { once: true });
  else sayReady();
})(__BOARD_SDK_CONFIG__);
