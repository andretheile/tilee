// No frame takes the keyboard by itself. A widget, an
// embedded site or a preview of the library runs in a frame of another origin; it can focus itself
// at any moment, and what the person then types into the page (the chat, the gallery's search, a
// secret) goes to it. No attribute stops that in Chromium for a frame in another process: neither
// `inert` nor a permissions policy keeps such a frame from focusing its own elements (measured).
// So the page watches where the keyboard goes.
//
// What the page can see of the person's way into a frame: its own Tab key; whether the pointer is
// on the frame (`:hover` on the frame's element, for a mouse and after a tap alike; nothing of the
// pointer moving inside the frame reaches the page, measured); and whether the person is typing
// into a field of the page. A press inside the frame the page cannot see. So:
//
// - the page's own Tab within the last second, while it has not landed yet (in an element of the
//   page, or in a frame that was let in by it): the person's way in;
// - while the person types into a field of the page (a key that wrote into it, a character, a
//   deletion or a paste, within the last second): no frame is let in, wherever the pointer is. A
//   key that writes nothing (Enter that sends, Escape, Tab) ends the typing, and so does a press on
//   the page outside the field: the person left it. Arrow keys and shortcuts neither count nor end;
// - the pointer on the frame, however long ago it came there: the person's way in;
// - anything else: the frame's own doing.
//
// A frame let in is looked at again at the page's next key, press or focus, and while it has the
// keyboard its element carries `data-has-keyboard`, by which its tile shows a ring, so that a person
// who goes on typing sees where it goes. One that has the keyboard without the person's way in is
// stopped: taken away, so that the keyboard comes back to the page, until the person presses "Show
// it again", which is no pass. Only taking it away holds: after the page focuses one of
// its own elements, a frame of another process that grabs again keeps the keyboard while the page's
// `activeElement` and `hasFocus()` say otherwise, and nothing tells the page (measured). So a press
// into a widget within the typing second is stopped too: the person brings it back with one press.
//
// A finger leaves less to see than a mouse. A long press that selects text in a frame, a finger that
// draws in it, or a page that focuses its field once a tick is saved brings the keyboard there while
// `:hover` stays where the last tap was; and Safari moves `:hover` to what is tapped on the page some
// 30 ms before the keyboard leaves the frame. So on a touch screen a frame without the person's way in
// is stopped only while somebody writes elsewhere (`writesElsewhere`). When nobody does, there is
// nothing to take (`idle`): a frame of the person's own keeps the keyboard, and one that may not have it
// (another account's, a preview) loses it again without a word.

/** `idle`: no way in was seen, on a touch screen on which nobody writes. */
export type Evidence = 'person' | 'unsure' | 'idle' | 'none';
/** `stop` for a frame that is `idle` only takes the keyboard back. */
export type Verdict = 'allow' | 'stop';

interface Guarded {
  /** What the frame's owner says to the keyboard arriving in it, given what the page saw. */
  decide: (evidence: Evidence) => Verdict;
  onStopped: () => void;
}

/** How long after the page's own Tab key the keyboard arriving in a frame is that key's doing. */
const TAB_MS = 1000;
/** How long after a key that wrote into a field of the page no frame is let in. */
const TYPING_MS = 1000;
/** How long after a field or another frame had the keyboard a touch screen counts as written on. */
const WRITING_MS = 1000;
/** An on-screen keyboard takes more of the page's height than this, a browser's own bars take less. */
const KEYS_PX = 150;
/** A phone or a tablet: `:hover` is where the last tap was. */
const TOUCH = '(hover: none)';
/** How often the page looks where the keyboard is, besides the window's blur. */
const LOOK_MS = 25;
/**
 * Forty looks a second are nearly all that an untouched board does, and on an old tablet they alone keep
 * its processor busy. So a slow device (`lookLessAtRest`) looks this often while nobody does anything.
 */
const REST_MS = 500;
/** Rest begins this long after the last thing the page saw a person do: longer than the browser counts an action. */
const REST_AFTER_MS = 6000;
/** On a wall a frame gives the keyboard up after this long: whoever pressed there has gone. */
const GIVE_UP_MS = 60_000;
/** The keys in a field that write nothing and end the typing: they send, close or leave. */
// i18n-ignore
const ENDS_TYPING = new Set(['Enter', 'Escape', 'Tab']);

const guarded = new Map<HTMLIFrameElement, Guarded>();
let started = false;
/** The page's own last key or press, and its last Tab. */
let lastInput = -Infinity;
let lastTab = -Infinity;
/** When the person last wrote into a field of the page, and into which. */
let typedAt = -Infinity;
let typedIn: Element | null = null;
/** When a field of the page was last seen with the keyboard. */
let fieldAt = -Infinity;
/** The most height the page had at its present width: without an on-screen keyboard. */
let tallest = { width: 0, height: 0 };
/** Where the keyboard legitimately is: an element of the page, or a frame the person went into. */
let place: HTMLElement | null = null;
let allowed: HTMLIFrameElement | null = null;
/** The frame whose element says it has the keyboard (`data-has-keyboard`). */
let marked: HTMLIFrameElement | null = null;
let looking = 0;
/** How often it looks now: LOOK_MS, or REST_MS at rest. */
let every = LOOK_MS;
/** Whether this device rests at all, and whether it is a wall. */
let rests = false;
let isWall = false;
/** When the page last saw a person do something, or the keyboard move. */
let livelyAt = -Infinity;
/**
 * Until when each frame gives no mark, decided when it last got the
 * keyboard. The page cannot see a press inside a frame. What it sees: its own last press or key
 * (`lastInput`; for a tap, the browser counts it from its end, so the end counts too); which frame
 * had the keyboard, looked at every 25 ms (at rest see `pace`); and, by looking as often, when the
 * browser began to count an action of the person's as recent (`edgeAt`; it counts one for about 5
 * seconds and longer while more follow), which in the page happens a moment before or after a frame of
 * another process comes in by a press in it.
 *
 * A frame came in by a press or key in it when the page's own last action is older than 5 seconds,
 * and either nothing counts now (any action from here on, while it keeps the keyboard, is in it) or
 * what counts began within 200 ms of its coming in and no other frame came in around then: it waits
 * for nothing. Otherwise it came in while an action that was not inside it may still count (a press
 * on the page or in another frame, "Press to use", the page's own Tab, a pointer resting on it while
 * one counted), and that action must run out first: the wait runs 5 seconds from the person's last
 * action that was not inside it, which is the page's own last press or key, or one inside another
 * frame that had the keyboard until then (not from the moment it came in). A
 * later action either is inside it or is on the page, which looks at it again (`allowed`). After a
 * press on that very frame's own "Press to use" (`pressedToUse`), the wait is one second, which lets
 * a page use that press for up to three marks (a frame's most in five seconds) without a press inside.
 */
const letIn = new WeakMap<HTMLIFrameElement, { at: number; until: number }>();
/** How long the browser counts a press or key as the person's (transient activation), as the page counts its own. */
const ACTION_COUNTS_MS = 5000;
/** The wait after a press on a frame's own "Press to use". */
const IN_USE_WAIT_MS = 1000;
/** How near the beginning of what counts a frame must come in to have been brought in by it. */
const EDGE_MS = 200;
let counting = false;
let edgeAt = -Infinity;
let lastLetInAt = -Infinity;
/** The frame last seen with the keyboard and when, and when another frame than it was last seen with it. */
let heldBy: HTMLIFrameElement | null = null;
let heldAt = -Infinity;
let heldByOtherAt = -Infinity;
/** The last press on a frame's own "Press to use", and which frame's. */
let coverFrame: HTMLIFrameElement | null = null;
let coverAt = -Infinity;
const activationOn = (): boolean => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;

const now = () => performance.now();

/** A field the person writes into: text inputs, text areas, editable content. */
function isField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image'].includes(target.type);
}

/**
 * For a slow device: the page looks less often while nobody does anything (`pace`). `wall`: a frame
 * there does not keep the keyboard of somebody who left.
 */
export function lookLessAtRest({ wall }: { wall: boolean }): void {
  rests = true;
  isWall = wall;
}

/** Whether an on-screen keyboard shows, by the height it takes from the page. */
function keysShow(): boolean {
  const view = window.visualViewport;
  if (!view) return true;
  const [width, height] = [Math.round(view.width * view.scale), view.height * view.scale];
  if (width !== tallest.width || height > tallest.height) tallest = { width, height };
  return tallest.height - height > KEYS_PX;
}

/**
 * Whether somebody writes, or did a moment ago, elsewhere than in `frame`: in a field of the page, or in
 * another frame, which counts while the on-screen keyboard shows and as long as it may still be on its
 * way after they came in. Without a touch screen the page cannot tell, and says yes.
 */
function writesElsewhere(frame: HTMLIFrameElement, t: number): boolean {
  if (!window.matchMedia(TOUCH).matches || t - fieldAt < WRITING_MS) return true;
  const otherAt = heldBy === frame ? heldByOtherAt : heldAt;
  return t - otherAt < WRITING_MS && (keysShow() || t - lastLetInAt < WRITING_MS);
}

/** Looks every `ms` from here on. */
function lookEvery(ms: number): void {
  if (!looking || every === ms) return;
  window.clearInterval(looking);
  every = ms;
  looking = window.setInterval(look, ms);
}

/** The page saw a person do something: no rest now. */
function lively(): void {
  livelyAt = now();
  lookEvery(LOOK_MS);
}

/**
 * Whether the page may look less often, asked after each look. A rest must not blur whose action brought
 * the keyboard into a frame (markWaitUntil), and it does not:
 *
 * - from the page into a frame, the window's own blur has the page look at once, rest or not;
 * - from a frame that keeps the keyboard into another one, the page only learns at its next look, and
 *   then what counts and the frame's coming in look like one press in it. They are, unless a key was
 *   pressed in the frame that had the keyboard while the pointer lay on the other one. So there is no
 *   rest while a frame has the keyboard and the pointer (or the last tap) is not on that same frame.
 */
function pace(): void {
  if (!rests || !looking) return;
  const active = document.activeElement;
  const inFrame = active instanceof HTMLIFrameElement;
  const quiet = now() - livelyAt;
  if (inFrame && isWall && quiet >= GIVE_UP_MS) takeKeyboard(active);
  lookEvery(quiet >= REST_AFTER_MS && (!inFrame || active.matches(':hover')) ? REST_MS : LOOK_MS);
}

function start(): void {
  if (started) return;
  started = true;
  document.addEventListener(
    'keydown',
    (event) => {
      // A key passed on from inside a frame (frames.ts, keyFrom) is not one pressed on the page.
      if (!event.isTrusted) return;
      lively();
      lastInput = now();
      if (event.key === 'Tab') lastTab = lastInput;
      // Sent, closed or left: no longer typing (a key that writes after all, Shift+Enter in a text
      // area, is counted by its `input` below, which comes after this).
      if (ENDS_TYPING.has(event.key) && isField(event.target)) typedAt = -Infinity;
      // A frame let in is looked at again at the page's next key.
      allowed = null;
    },
    true,
  );
  // What the person wrote into a field of the page: a character, a deletion, a paste.
  document.addEventListener(
    'input',
    (event) => {
      if (!event.isTrusted || !isField(event.target)) return;
      typedAt = now();
      typedIn = event.target as Element;
    },
    true,
  );
  for (const type of ['pointerdown', 'mousedown', 'touchstart'] as const) {
    document.addEventListener(
      type,
      (event) => {
        lively();
        lastInput = now();
        allowed = null;
        // A press on the page outside the field the person typed into: they left it.
        if (!(typedIn && event.target instanceof Node && typedIn.contains(event.target))) typedAt = -Infinity;
      },
      true,
    );
  }
  // The end of a press on the page: the browser counts a tap as the person's from here, so a
  // frame that has the keyboard is looked at again from it.
  for (const type of ['pointerup', 'mouseup', 'touchend'] as const) {
    document.addEventListener(
      type,
      () => {
        lively();
        lastInput = now();
        allowed = null;
      },
      true,
    );
  }
  keysShow();
  window.visualViewport?.addEventListener('resize', keysShow);
  document.addEventListener(
    'focusin',
    (event) => {
      const target = event.target;
      if (target instanceof HTMLIFrameElement) noteHolder(target, now());
      if (isField(target)) fieldAt = now();
      if (target instanceof HTMLElement && !(target instanceof HTMLIFrameElement)) {
        place = target;
        allowed = null;
        // The Tab landed in the page: it is used up, and no frame that grabs after it is its doing.
        lastTab = -Infinity;
      }
    },
    true,
  );
  for (const type of ['blur', 'focus'] as const) {
    window.addEventListener(type, () => {
      lively();
      look();
    });
  }
}

/** What the page saw of the person's way into `frame`, now. */
function evidenceFor(frame: HTMLIFrameElement): Evidence {
  const t = now();
  if (lastTab === lastInput && t - lastTab < TAB_MS) return 'person';
  if (!frame.matches(':hover')) return writesElsewhere(frame, t) ? 'none' : 'idle';
  return t - typedAt < TYPING_MS ? 'unsure' : 'person';
}

/** The focus out of `frame`, back to where it was (or to nobody). `idle`: to no field, which would bring the on-screen keyboard up. */
function takeBack(frame: HTMLIFrameElement, idle = false): void {
  const back = place && place.isConnected && place !== document.body && !place.closest('[inert]') && !(idle && isField(place)) ? place : null;
  const restore = () => {
    if (document.activeElement !== frame && document.activeElement !== document.body && document.activeElement !== null) return;
    // Out of the frame, then the page's own window, then its element.
    if (document.activeElement === frame) frame.blur();
    window.focus();
    if (back) back.focus({ preventScroll: true });
    if (document.activeElement === frame) frame.blur();
  };
  restore();
  // A focus moved while the window is losing it may not hold: once more, after this turn.
  window.setTimeout(restore, 0);
  requestAnimationFrame(restore);
}

/** Looks where the keyboard is now, and answers a frame that has it without the person's action. */
function look(): void {
  watchAction();
  const active = document.activeElement;
  if (isField(active)) fieldAt = now();
  const entry = active instanceof HTMLIFrameElement && active !== allowed ? guarded.get(active) : undefined;
  if (entry && active instanceof HTMLIFrameElement) {
    const evidence = evidenceFor(active);
    if (entry.decide(evidence) === 'allow') {
      const t = now();
      letIn.set(active, { at: t, until: markWaitUntil(active, t, evidence) });
      lastLetInAt = t;
      allowed = active;
      // A Tab that led here is used up: another frame that grabs after it is not its doing.
      if (lastTab === lastInput) lastTab = -Infinity;
    } else if (evidence === 'idle') {
      takeBack(active, true);
    } else {
      takeBack(active);
      entry.onStopped();
    }
  }
  if (active instanceof HTMLIFrameElement) noteHolder(active, now());
  showKeyboard();
  if (counting) livelyAt = now();
  pace();
}

/** Which frame has the keyboard, seen now. */
function noteHolder(frame: HTMLIFrameElement, t: number): void {
  if (frame !== heldBy) {
    livelyAt = t;
    if (heldBy) heldByOtherAt = heldAt;
    heldBy = frame;
  }
  heldAt = t;
}

/**
 * Until when `frame`, let in now, gives no mark: now, when it came in by a press or key inside
 * it; otherwise until the person's last action that was not inside it has run out (5 seconds), or one
 * second after a press on its own "Press to use" when that was the last. One that came in with nobody
 * writing (`idle`) is not taken for pressed: what counts may be a tap in the frame it took the keyboard from.
 */
function markWaitUntil(frame: HTMLIFrameElement, t: number, evidence: Evidence): number {
  const fresh = evidence !== 'idle' && (!counting || (t - edgeAt <= EDGE_MS && lastLetInAt < edgeAt - EDGE_MS));
  if (fresh && t - lastInput >= ACTION_COUNTS_MS) return t;
  // Another frame that had the keyboard may have had a press in it until the look after it was last seen there.
  const otherFrame = Math.min(t, (heldBy === frame ? heldByOtherAt : heldAt) + every);
  const last = Math.max(lastInput, otherFrame);
  if (coverFrame === frame && coverAt >= last) return coverAt + IN_USE_WAIT_MS;
  return last + ACTION_COUNTS_MS;
}

/** When the browser began to count an action of the person's as recent, looked at every 25 ms and before every let-in. */
function watchAction(): void {
  const on = activationOn();
  if (on && !counting) edgeAt = now();
  counting = on;
}

/**
 * Whether `frame` got the keyboard other than by a press or key inside
 * it and its wait has not run out yet (or the page never saw it come in): then it gives no mark yet.
 */
export function cameInByItself(frame: HTMLIFrameElement): boolean {
  // At rest its press may be younger than the last look.
  if (every !== LOOK_MS) look();
  const entry = letIn.get(frame);
  return !entry || now() < entry.until;
}

/**
 * When `frame` was last seen with the keyboard, looked at every 25 ms and at each focus: now while it
 * has it, and never when another frame had it since.
 */
export function keyboardSeenAt(frame: HTMLIFrameElement): number {
  if (document.activeElement === frame) return now();
  return heldBy === frame ? heldAt : -Infinity;
}

/** When the person was last in `frame`, as far as the page saw; -Infinity when never. */
export function usedAt(frame: HTMLIFrameElement): number {
  return Math.max(letIn.get(frame)?.at ?? -Infinity, keyboardSeenAt(frame));
}

/** The person pressed "Press to use" of `frame` (or pressed Enter or Space on it), now. */
export function pressedToUse(frame: HTMLIFrameElement): void {
  coverFrame = frame;
  coverAt = now();
}

/** The frame that has the keyboard says so on its element, for its tile's ring. */
function showKeyboard(): void {
  const active = document.activeElement;
  const holder = active instanceof HTMLIFrameElement && active === allowed && guarded.has(active) && document.hasFocus() ? active : null;
  if (holder === marked) return;
  marked?.removeAttribute('data-has-keyboard');
  holder?.setAttribute('data-has-keyboard', '');
  marked = holder;
}

/**
 * Watches one frame. `decide` says what the keyboard arriving in it gets: allowed, or stopped (the
 * focus goes back, and the owner takes the frame away). Returns what ends the watch.
 */
export function guardFrame(frame: HTMLIFrameElement, options: { decide: (evidence: Evidence) => Verdict; onStopped: () => void }): () => void {
  start();
  const entry: Guarded = { decide: options.decide, onStopped: options.onStopped };
  guarded.set(frame, entry);
  if (!looking) {
    every = LOOK_MS;
    looking = window.setInterval(look, LOOK_MS);
  }
  // It may have the keyboard already.
  look();
  return () => {
    if (guarded.get(frame) === entry) guarded.delete(frame);
    if (allowed === frame) allowed = null;
    if (marked === frame) {
      frame.removeAttribute('data-has-keyboard');
      marked = null;
    }
    if (guarded.size === 0 && looking) {
      window.clearInterval(looking);
      looking = 0;
    }
  };
}

/** Takes the keyboard out of `frame` when it has it (a preview no longer tried, a widget no longer in use). */
export function takeKeyboard(frame: HTMLIFrameElement): void {
  if (allowed === frame) allowed = null;
  if (document.activeElement === frame) takeBack(frame);
  showKeyboard();
}

/** The verdict for a widget of the person's own: their way in is allowed, and what takes nothing from anybody; anything else stopped. */
export function ownWidgetVerdict(): (evidence: Evidence) => Verdict {
  return (evidence) => (evidence === 'person' || evidence === 'idle' ? 'allow' : 'stop');
}
