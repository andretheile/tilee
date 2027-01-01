// How often the page looks where the keyboard is (shell/src/parts/focus-guard.ts), without a browser: forty
// times a second, and on a slow device or a wall (lookLessAtRest) twice a second while nobody does
// anything, since on an old tablet those looks alone keep the processor busy. Whatever a person does
// ends the rest at once; there is none while the pointer is elsewhere than in the frame that has the
// keyboard; and a press in another frame after a rest is still seen as one in it, so that its mark is
// taken. And what a frame may on a touch screen, where a finger in it leaves nothing to see: it is stopped
// only when it takes the keyboard from somebody who writes. The browser is played by a few stand-ins for
// what the module reads of it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeElement {
  readonly isConnected = true;
  readonly isContentEditable = false;
  hovered = false;
  matches(): boolean {
    return this.hovered;
  }
  closest(): null {
    return null;
  }
  setAttribute(): void {}
  removeAttribute(): void {}
  blur(): void {
    if (page.activeElement === this) page.activeElement = body;
  }
  focus(): void {}
}
class FakeFrame extends FakeElement {}
class FakeField extends FakeElement {
  readonly type = 'text';
}

const body = new FakeElement();
const page = {
  activeElement: body as FakeElement,
  body,
  hasFocus: () => true,
  addEventListener: (type: string, listener: (event: object) => void) => void listeners.set(type, listener),
};
const listeners = new Map<string, (event: object) => void>();
const activation = { isActive: false };
/** A phone, and the height an on-screen keyboard leaves of its page. */
let touch = false;
const view = { width: 390, height: 844, scale: 1, addEventListener: () => {} };
let clock = 0;
/** The page's one interval: how often it looks, and the look. */
let interval: { ms: number; look: () => void } | null = null;

type Decide = (evidence: string) => 'allow' | 'stop';
type Guard = {
  guardFrame: (frame: FakeFrame, options: { decide: Decide; onStopped: () => void }) => () => void;
  ownWidgetVerdict: () => Decide;
  lookLessAtRest: (options: { wall: boolean }) => void;
  cameInByItself: (frame: FakeFrame) => boolean;
};

/** `ms` pass, with the looks that fall into them. */
function pass(ms: number): void {
  const end = clock + ms;
  while (interval && clock + interval.ms <= end) {
    clock += interval.ms;
    interval.look();
  }
  clock = end;
}

/**
 * The person presses in `frame`: the page finds the keyboard there and the pointer on it. Only its window
 * says so, by its blur, and only when the keyboard was on the page and not in another frame.
 */
function pressIn(frame: FakeFrame, others: FakeFrame[]): void {
  const fromPage = page.activeElement === body;
  for (const other of others) other.hovered = false;
  frame.hovered = true;
  page.activeElement = frame;
  activation.isActive = true;
  if (fromPage) listeners.get('window blur')!({});
}

let guard: Guard;
let one: FakeFrame;
let two: FakeFrame;
beforeEach(async () => {
  vi.resetModules();
  listeners.clear();
  interval = null;
  clock = 100_000;
  page.activeElement = body;
  activation.isActive = false;
  touch = false;
  view.height = 844;
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('HTMLIFrameElement', FakeFrame);
  vi.stubGlobal('HTMLInputElement', FakeField);
  vi.stubGlobal('HTMLTextAreaElement', class {});
  vi.stubGlobal('Node', FakeElement);
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: () => void) => void listeners.set(`window ${type}`, listener),
    setInterval: (look: () => void, ms: number) => {
      interval = { look, ms };
      return 1;
    },
    clearInterval: () => void (interval = null),
    setTimeout: () => 0,
    focus: () => {},
    matchMedia: () => ({ matches: touch }),
    visualViewport: view,
  });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('navigator', { userActivation: activation });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  guard = (await import('../src/parts/focus-guard.ts')) as unknown as Guard;
  one = new FakeFrame();
  two = new FakeFrame();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const watch = () => {
  const stopped: FakeFrame[] = [];
  for (const frame of [one, two]) guard.guardFrame(frame, { decide: guard.ownWidgetVerdict(), onStopped: () => stopped.push(frame) });
  return stopped;
};

it('looks forty times a second everywhere else, however long nobody does anything', () => {
  watch();
  pass(10 * 60_000);
  expect(interval?.ms).toBe(25);
});

it('looks twice a second at rest on a slow device, and often again at a press on the page, in a frame, or when the window loses the focus', () => {
  guard.lookLessAtRest({ wall: false });
  watch();
  expect(interval?.ms).toBe(500);

  listeners.get('pointerdown')!({ target: body });
  expect(interval?.ms).toBe(25);
  pass(7000);
  expect(interval?.ms).toBe(500);

  pressIn(one, [two]);
  expect(interval?.ms).toBe(25);
  // As long as the browser counts the press, and some seconds more.
  pass(4500);
  activation.isActive = false;
  pass(5000);
  expect(interval?.ms).toBe(25);
  pass(2000);
  expect(interval?.ms).toBe(500);
});

it('does not rest while a frame has the keyboard and the pointer is not on it; on a wall that frame gives it up after a minute', () => {
  guard.lookLessAtRest({ wall: false });
  watch();
  pressIn(one, [two]);
  pass(100);
  activation.isActive = false;
  one.hovered = false;
  pass(5 * 60_000);
  expect(interval?.ms).toBe(25);
  expect(page.activeElement).toBe(one);

  guard.lookLessAtRest({ wall: true });
  pass(1000);
  expect(page.activeElement).toBe(body);
  pass(7000);
  expect(interval?.ms).toBe(500);
});

it('takes a press in another frame after a rest for one in it, before its next look too; a frame that takes the keyboard by itself is stopped', () => {
  guard.lookLessAtRest({ wall: true });
  const stopped = watch();
  pressIn(one, [two]);
  pass(100);
  activation.isActive = false;
  pass(20_000);
  expect(interval?.ms).toBe(500);

  pass(130);
  pressIn(two, [one]);
  // Its mark arrives some milliseconds after the press, long before the next look.
  clock += 60;
  expect(guard.cameInByItself(two)).toBe(false);
  expect(interval?.ms).toBe(25);
  expect(stopped).toEqual([]);

  pass(100);
  activation.isActive = false;
  pass(20_000);
  page.activeElement = one;
  pass(500);
  expect(stopped).toEqual([one]);
});

describe('on a touch screen, a frame that has the keyboard and no tap in it was seen', () => {
  let stopped: FakeFrame[];
  beforeEach(() => {
    touch = true;
    stopped = watch();
  });

  it('stays and keeps it while nobody writes: after a press on the page, and long after another tile was used', () => {
    listeners.get('pointerdown')!({ target: body });
    pass(300);
    page.activeElement = one;
    pass(5000);
    pressIn(two, [one]);
    pass(5000);
    page.activeElement = one;
    pass(5000);
    expect(stopped).toEqual([]);
    expect(page.activeElement).toBe(one);
  });

  it('is stopped when it takes it from a field of the page, however long the person has been in that', () => {
    page.activeElement = new FakeField();
    pass(20_000);
    page.activeElement = one;
    pass(25);
    expect(stopped).toEqual([one]);
  });

  it('is stopped when it takes it from another tile the person has just gone into, or writes in with the on-screen keyboard', () => {
    pressIn(two, [one]);
    pass(100);
    page.activeElement = one;
    pass(25);
    expect(stopped).toEqual([one]);

    pressIn(two, [one]);
    view.height = 500;
    pass(20_000);
    page.activeElement = one;
    pass(25);
    expect(stopped).toEqual([one, one]);
  });

  it('loses it again without being stopped, when it may not have it', () => {
    const preview = new FakeFrame();
    guard.guardFrame(preview, { decide: () => 'stop', onStopped: () => stopped.push(preview) });
    page.activeElement = preview;
    pass(25);
    expect(page.activeElement).toBe(body);
    expect(stopped).toEqual([]);
  });
});
