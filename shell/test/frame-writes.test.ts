// When the page takes a write of another account's tile that the person may edit, without a
// browser: shell/src/tile/frames.ts (actedIn) with what shell/src/parts/focus-guard.ts saw of the keyboard. Only
// the person's own action in that very frame counts: a press, tap or key in it while it has the
// keyboard, or a field of it that saves on being left, within a second of the keyboard leaving it. A
// press on the page around it or in another tile, which the browser counts as the person's action for
// the whole page, is not one: else such a tile could wait for the person's next press anywhere on the
// board and save then, which tells its owner when they look. The browser is played by a few stand-ins
// for what the two modules read of it.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const SHELL = path.resolve(import.meta.dirname, '..', 'src');

/** A stand-in for an element of the page, and one for a frame's element. */
class FakeElement {
  readonly isConnected = true;
  readonly isContentEditable = false;
  matches(): boolean {
    return false;
  }
  closest(): null {
    return null;
  }
  setAttribute(): void {}
  removeAttribute(): void {}
  blur(): void {}
  focus(): void {}
}
class FakeFrame extends FakeElement {}

const body = new FakeElement();
const page = {
  activeElement: body as FakeElement,
  body,
  hasFocus: () => true,
  addEventListener: () => {},
};
const windowListeners = new Map<string, () => void>();
const fakeWindow = {
  addEventListener: (type: string, listener: () => void) => windowListeners.set(type, listener),
  setInterval: () => 1,
  clearInterval: () => {},
  setTimeout: () => 0,
  focus: () => {},
  matchMedia: () => ({ matches: false }),
};
const activation = { isActive: false };
let clock = 100_000;

// The modules are read by a path the hub's typecheck does not follow: they are written against the
// browser's types, which the hub's own code does not have.
type Frames = { actedIn: (frame: FakeFrame | null, at?: number) => boolean };
type Guard = { guardFrame: (frame: FakeFrame, options: { decide: () => 'allow' | 'stop'; onStopped: () => void }) => () => void };
let actedIn: Frames['actedIn'];
let guardFrame: Guard['guardFrame'];

/** The page looks where the keyboard is, as it does every 25 ms and at each focus of its window. */
function look(): void {
  windowListeners.get('blur')!();
}

/** The keyboard goes to `element` and the page has looked, at `at`. */
function keyboardTo(element: FakeElement, at: number): void {
  clock = at;
  page.activeElement = element;
  look();
}

beforeAll(async () => {
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('HTMLIFrameElement', FakeFrame);
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLTextAreaElement', class {});
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('navigator', { userActivation: activation });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  const frames = path.join(SHELL, 'tile', 'frames.ts');
  const guard = path.join(SHELL, 'parts/focus-guard.ts');
  ({ actedIn } = (await import(frames)) as Frames);
  ({ guardFrame } = (await import(guard)) as Guard);
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a write of another account\'s tile', () => {
  let tile: FakeFrame;
  let other: FakeFrame;
  beforeEach(() => {
    // Fresh frames each time, and the keyboard on the page, with nothing the person did counted.
    tile = new FakeFrame();
    other = new FakeFrame();
    for (const frame of [tile, other]) guardFrame(frame, { decide: () => 'allow', onStopped: () => {} });
    activation.isActive = false;
    keyboardTo(body, clock + 60_000);
  });

  it('is the person\'s while they just pressed, tapped or typed in that frame and it has the keyboard', () => {
    keyboardTo(tile, clock + 10);
    activation.isActive = true;
    expect(actedIn(tile)).toBe(true);
    // Typing on in its field: the browser counts each key, and the frame keeps the keyboard, also a
    // moment later when a debounced save goes out.
    clock += 800;
    expect(actedIn(tile)).toBe(true);
  });

  it('is not the person\'s after a press on the page around it, or in another tile, while it did not have the keyboard', () => {
    // A press on the page: the browser counts it for the whole page, the frames in it included.
    activation.isActive = true;
    expect(actedIn(tile)).toBe(false);
    // A press in another tile.
    keyboardTo(other, clock + 10);
    expect(actedIn(other)).toBe(true);
    expect(actedIn(tile)).toBe(false);
  });

  it('is not the person\'s once the browser no longer counts their action, though the frame still has the keyboard', () => {
    keyboardTo(tile, clock + 10);
    activation.isActive = false;
    expect(actedIn(tile)).toBe(false);
  });

  it('is the person\'s within a second after the keyboard left the frame by a press elsewhere, as a field that saves on being left does, and not later', () => {
    keyboardTo(tile, clock + 10);
    const left = clock;
    // The press on the page took the keyboard; the browser counts it.
    keyboardTo(body, left + 20);
    activation.isActive = true;
    expect(actedIn(tile, left + 30)).toBe(true);
    expect(actedIn(tile, left + 900)).toBe(true);
    // A later press on the page is not one of the tile's.
    clock = left + 3000;
    expect(actedIn(tile)).toBe(false);
  });

  it('is not the person\'s when the keyboard went from it into another tile, even at once', () => {
    keyboardTo(tile, clock + 10);
    keyboardTo(other, clock + 25);
    activation.isActive = true;
    expect(actedIn(tile)).toBe(false);
    expect(actedIn(other)).toBe(true);
  });

  it('is not the person\'s without a frame', () => {
    activation.isActive = true;
    expect(actedIn(null)).toBe(false);
  });
});

describe('the page\'s widget frame', () => {
  it('asks actedIn of a write of another account\'s tile, and nothing of the page as a whole', () => {
    const source = fs.readFileSync(path.join(SHELL, 'tile', 'frame-writes.ts'), 'utf8');
    expect(source).toContain('const acted = !terms.needsGesture || actedIn(element());');
    expect(source).toContain('if (!acted && !again) return false;');
    expect(source).toContain('if (!mayWrite(talk, message)) {');
    expect(source).not.toContain('userActivation');
  });
});
