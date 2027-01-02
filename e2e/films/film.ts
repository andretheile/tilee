// A film of the page, made of pictures: a story presses and types as a person would, and after each
// step the page is photographed once it has come to rest. The pointer, the captions and the soft change
// from one picture to the next are drawn afterwards, so a film is sharp, small and the same every time,
// however slow the machine is. ffmpeg writes it as a GIF, for the README, as an MP4, and as a small MP4
// with a still picture, for the documentation pages.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Locator, Page } from '@playwright/test';
import sharp from 'sharp';
import { STANDARD_MIX } from '../../shell/src/shared/theme/paints.ts';
import { STYLE_PRESETS } from '../../shell/src/shared/theme/presets.ts';

export const OUT = fileURLToPath(new URL('./out/', import.meta.url));
const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 25;
const GIF_WIDTH = 960;
const GIF_FPS = 12.5;
const SMALL_WIDTH = 1280;
const FRAME = 1000 / FPS;
/** What is said stands below this. */
const SAID_FROM = 960;

/** The stage is dove blue, which leads the standard look, and what is said on it is in the look's ink and type. */
const STAGE = STANDARD_MIX[0]!;
const INK = STYLE_PRESETS.tilee.light.fg;
const SPOT = STANDARD_MIX[2]!;
/** The standard look's type, for what the films draw themselves. */
export const RUBIK = `@font-face { font-family: 'Rubik Tilee'; font-weight: 400 700; src: url(data:font/woff2;base64,${fs.readFileSync(new URL('../../shell/src/looks/fonts/rubik-tilee.woff2', import.meta.url)).toString('base64')}) format('woff2'); }`;

/** A screen on the stage: the page that is filmed, and where it stands. Its height follows the page's. */
export interface Screen {
  page: Page;
  x: number;
  y: number;
  w: number;
  /** A phone has an edge around it, and a finger in place of a pointer. */
  phone?: boolean;
}

type Point = { x: number; y: number };
/** What stands still: the screens of a scene, what each of them shows, and what stands under them. */
interface Stand {
  screens: readonly Screen[];
  shots: string[];
  caption: string;
}
/** One picture of the film: what stands, and where the pointer is. */
interface Cut extends Stand {
  pointer: (Point & { down: boolean; phone: boolean; carries?: string }) | null;
  /** The cut this one is still coming from, and how far it has come. */
  from?: Stand & { done: number };
}
type Plate = { stand: Stand; pixels: Buffer };
type Grounds = Map<readonly Screen[], Map<string, Buffer>>;

const same = (a: Stand | undefined, b: Stand | undefined): boolean =>
  a !== undefined && b !== undefined && a.screens === b.screens && a.caption === b.caption && a.shots.join() === b.shots.join();

const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export class Film {
  readonly #name: string;
  readonly #browser: Browser;
  #screens: readonly Screen[];
  readonly #cuts: Cut[] = [];
  readonly #pictures = new Map<string, Buffer>();
  #shots: string[] = [];
  #caption = '';
  #pointer: Cut['pointer'] = null;
  /** The parts that the film of a minute takes from this one, by their first picture and the one after their last. */
  readonly #parts: Record<string, [from: number, to: number | undefined]> = {};

  constructor(browser: Browser, name: string, screens: readonly Screen[]) {
    this.#browser = browser;
    this.#name = name;
    this.#screens = screens;
  }

  /** Another scene: these screens from here on, which come softly in place of those before. */
  scene(screens: readonly Screen[]): void {
    this.#screens = screens;
    this.#pointer = null;
  }

  /** From here on it is this part, which `joined` can take out of the film, until the next one or, without a name, none. */
  part(name?: string): void {
    for (const open of Object.values(this.#parts)) open[1] ??= this.#cuts.length;
    if (name) this.#parts[name] = [this.#cuts.length, undefined];
  }

  /** The line under the screens, from here on. */
  say(caption: string): void {
    this.#caption = caption;
  }

  /** What the screens show now, for so long. What changed since the last picture comes softly. */
  async show(ms: number, soft = 240): Promise<void> {
    const before = this.#cuts.at(-1);
    this.#shots = await Promise.all(this.#screens.map((screen) => (ms < 200 ? this.#shoot(screen.page) : this.#settled(screen.page))));
    const changed = before && !same(before, { screens: this.#screens, shots: this.#shots, caption: this.#caption });
    let left = ms;
    if (changed && soft > 0) {
      const steps = Math.round(soft / FRAME);
      for (let n = 1; n < steps; n++) this.#cut({ screens: before.screens, shots: before.shots, caption: before.caption, done: n / steps });
      left -= soft;
    }
    for (let at = 0; at < left; at += FRAME) this.#cut();
  }

  /** The pointer goes there, and presses; `does` is what follows from it on a page that a film plays itself. */
  async press(target: Locator, { hold = 500, soft = 240, before = 160, at, does }: { hold?: number; soft?: number; before?: number; at?: { x: number; y: number }; does?: () => Promise<void> } = {}): Promise<void> {
    await this.point(target, { at });
    for (let n = 0; n < before / FRAME; n++) this.#cut();
    this.#pointer = { ...this.#pointer!, down: true };
    for (let n = 0; n < 4; n++) this.#cut();
    // On a phone too: a tap would leave the browser's own blue mark in the picture.
    await target.click({ position: at });
    await does?.();
    // A finger leaves the glass again, and hides nothing of what comes; a pointer stays.
    this.#pointer = this.#pointer!.phone ? null : { ...this.#pointer!, down: false };
    await this.show(hold, soft);
  }

  /** The pointer goes there. */
  async point(target: Locator, { at }: { at?: { x: number; y: number } } = {}): Promise<void> {
    await this.#intoView(target);
    const screen = this.#screens.find((one) => one.page === target.page())!;
    const box = (await target.boundingBox())!;
    const size = screen.page.viewportSize()!;
    const scale = screen.w / size.width;
    const to = { x: screen.x + (box.x + (at?.x ?? box.width / 2)) * scale, y: screen.y + (box.y + (at?.y ?? box.height / 2)) * scale };
    const phone = screen.phone === true;
    const from = this.#pointer?.phone === phone ? this.#pointer : { x: to.x + (phone ? 60 : -260), y: to.y + (phone ? 120 : 180) };
    const far = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(1, Math.round(Math.min(760, 240 + far * 0.55) / FRAME));
    for (let n = 1; n <= steps && far > 2; n++) {
      const t = ease(n / steps);
      this.#pointer = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, down: false, phone };
      this.#cut();
    }
    this.#pointer = { ...to, down: false, phone };
    // The page hears of it too: what shows itself under the pointer is in the next picture.
    if (!phone) await screen.page.mouse.move(box.x + (at?.x ?? box.width / 2), box.y + (at?.y ?? box.height / 2));
    await this.show(FRAME, 0);
  }

  /** A target outside its box, such as a button at the foot of a long window, is scrolled to where one can see it. */
  async #intoView(target: Locator): Promise<void> {
    await target.waitFor();
    const top = await target.evaluate((el) => {
      let box = el.parentElement;
      while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      const room = box && box !== document.body ? box.getBoundingClientRect() : { top: 0, bottom: innerHeight };
      const own = el.getBoundingClientRect();
      if (own.top >= room.top && own.bottom <= Math.min(room.bottom, innerHeight)) return null;
      return own.top < room.top ? 60 : Math.min(room.bottom, innerHeight) - room.top - own.height - 24;
    });
    if (top !== null) await this.scroll(target, { top });
  }

  /** A file is brought to `target` and let go there; `drop` is what the page then hears. */
  async bring(file: string, target: Locator, drop: { over: () => Promise<void>; drop: () => Promise<void> }, hold = 500): Promise<void> {
    const box = (await target.boundingBox())!;
    const screen = this.#screens.find((one) => one.page === target.page())!;
    const scale = screen.w / screen.page.viewportSize()!.width;
    const to = { x: screen.x + (box.x + box.width * 0.5) * scale, y: screen.y + (box.y + box.height * 0.5) * scale };
    const from = { x: WIDTH - 250, y: HEIGHT - 40 };
    const steps = Math.round(1100 / FRAME);
    let over = false;
    for (let n = 1; n <= steps; n++) {
      const t = ease(n / steps);
      this.#pointer = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, down: false, phone: false, carries: file };
      const inside = this.#pointer.x < screen.x + (box.x + box.width) * scale && this.#pointer.y < screen.y + (box.y + box.height) * scale;
      if (inside && !over) {
        over = true;
        await drop.over();
        await this.show(FRAME, 0);
      }
      this.#cut();
    }
    await this.show(hold);
    await drop.drop();
    this.#pointer = { ...to, down: false, phone: false };
    await this.show(hold);
  }

  /** The words are typed where the cursor stands, some letters to a picture. */
  async type(page: Page, text: string, { letters = 3, ms = 80 }: { letters?: number; ms?: number } = {}): Promise<void> {
    for (let n = 0; n < text.length; n += letters) {
      await page.keyboard.type(text.slice(n, n + letters));
      await this.show(ms, 0);
    }
  }

  /** What `target` is in, or the page, moves until it stands `top` pixels under the screen's upper edge. */
  async scroll(target: Locator, { top = 80, steps = 14 }: { top?: number; steps?: number } = {}): Promise<void> {
    for (let n = steps; n > 0; n--) {
      const left = await target.evaluate(
        (el, { top, part }) => {
          let box = el.parentElement;
          while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
          const from = box && box !== document.body ? box : document.scrollingElement!;
          const upper = from === document.scrollingElement ? 0 : from.getBoundingClientRect().top;
          const by = (el.getBoundingClientRect().top - upper - top) * part;
          from.scrollTop += by;
          return Math.abs(by);
        },
        { top, part: n === 1 ? 1 : 0.28 },
      );
      if (left < 0.5) break;
      await this.show(FRAME * 2, 0);
    }
  }

  hidePointer(): void {
    this.#pointer = null;
  }

  #cut(from?: Cut['from']): void {
    this.#cuts.push({ screens: this.#screens, shots: this.#shots, caption: this.#caption, pointer: this.#pointer, from });
  }

  /** The page once it is at rest: two pictures in a row that are the same. What stands longer is seen well. */
  async #settled(page: Page): Promise<string> {
    let last = await this.#shoot(page);
    for (let n = 0; n < 8; n++) {
      await page.waitForTimeout(60);
      const now = await this.#shoot(page);
      if (now === last) break;
      last = now;
    }
    return last;
  }

  /** A picture of the page; one that is the same as one before is that one. */
  async #shoot(page: Page): Promise<string> {
    const picture = await page.screenshot({ animations: 'disabled', caret: 'hide' });
    const key = createHash('sha1').update(picture).digest('hex');
    if (!this.#pictures.has(key)) this.#pictures.set(key, picture);
    return key;
  }

  /** Every stand of the film on one small sheet, to look a story through, also one that broke off. */
  async strip(): Promise<void> {
    // What stood for a third of a second or more: not every letter that was typed.
    const stands = this.#cuts.filter((cut, n) => !same(cut, this.#cuts[n + 1]) && same(cut, this.#cuts[n - 8]));
    const grounds = await this.#grounds();
    const [w, h] = [640, 360];
    const small = await Promise.all(stands.map(async (cut, n) => {
      const pixels = await this.#draw(grounds, cut);
      return { input: await sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } }).resize(w, h).jpeg().toBuffer(), left: (n % 3) * (w + 8), top: Math.floor(n / 3) * (h + 8) };
    }));
    fs.mkdirSync(OUT, { recursive: true });
    const height = Math.max(h, ...small.map((one) => one.top + h));
    await sharp({ create: { width: 3 * w + 16, height, channels: 3, background: '#fff' } }).composite(small).jpeg({ quality: 85 }).toFile(path.join(OUT, `${this.#name}.jpg`));
  }

  async #draw(grounds: Grounds, { screens, shots, caption }: Stand): Promise<Buffer> {
    const layers = await Promise.all(screens.map(async (screen, n) => ({ input: await this.#screenPicture(screen, shots[n]!), left: screen.x, top: screen.y })));
    return sharp(grounds.get(screens)!.get(caption)!).composite(layers).removeAlpha().raw().toBuffer();
  }

  /** Draws every picture and writes the film. */
  async write(): Promise<void> {
    fs.mkdirSync(OUT, { recursive: true });
    const file = (ending: string) => path.join(OUT, `${this.#name}${ending}`);
    const grounds = await this.#grounds();
    const pointers = await this.#pointers();
    const files: Record<string, Mark> = {};
    const raw = ['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${WIDTH}x${HEIGHT}`, '-r', String(FPS), '-i', '-'];
    // One pass without loss, from which both files are made.
    const whole = file('.whole.mkv');
    const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-y', ...raw, '-c:v', 'libx264rgb', '-preset', 'ultrafast', '-qp', '0', whole], { stdio: ['pipe', 'inherit', 'inherit'] });
    const ended = new Promise<number | null>((resolve) => ffmpeg.on('close', resolve));

    const plates: Plate[] = [];
    const plate = async (stand: Stand): Promise<Buffer> => {
      const known = plates.find((one) => same(one.stand, stand));
      if (known) return known.pixels;
      const pixels = await this.#draw(grounds, stand);
      plates.push({ stand, pixels });
      if (plates.length > 4) plates.shift();
      return pixels;
    };

    for (const cut of this.#cuts) {
      const now = await plate(cut);
      let pixels = now;
      if (cut.from) pixels = mix(await plate(cut.from), now, ease(cut.from.done));
      if (cut.pointer) {
        if (pixels === now) pixels = Buffer.from(now);
        const { phone, down, carries } = cut.pointer;
        if (carries) lay(pixels, (files[carries] ??= await fileMark(carries)), cut.pointer);
        lay(pixels, pointers[phone ? (down ? 'finger' : 'near') : down ? 'arrowDown' : 'arrow'], cut.pointer);
      }
      if (!ffmpeg.stdin.write(pixels)) await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
    }
    ffmpeg.stdin.end();
    if ((await ended) !== 0) throw new Error(`ffmpeg could not write ${whole}`);
    run('ffmpeg', ['-v', 'error', '-y', '-i', whole, '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file('.mp4')]);
    // The documentation's own: small enough for a phone, with its first picture to stand there until it is played.
    run('ffmpeg', ['-v', 'error', '-y', '-i', whole, '-vf', `scale=${SMALL_WIDTH}:-2:flags=lanczos`, '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '28', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file('.small.mp4')]);
    const first = this.#cuts[0]!;
    await sharp(await this.#draw(grounds, first), { raw: { width: WIDTH, height: HEIGHT, channels: 3 } }).resize(SMALL_WIDTH).jpeg({ quality: 72, mozjpeg: true }).toFile(file('.small.jpg'));
    run('ffmpeg', ['-v', 'error', '-y', '-i', whole, '-filter_complex',
      `fps=${GIF_FPS},scale=${GIF_WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=192:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`,
      '-loop', '0', file('.gif')]);
    fs.rmSync(whole);
    this.part();
    fs.writeFileSync(file('.parts.json'), JSON.stringify(this.#parts));
    console.log(`${this.#name}: ${(this.#cuts.length / FPS).toFixed(1)} s, GIF ${(fs.statSync(file('.gif')).size / 1e6).toFixed(1)} MB, MP4 ${(fs.statSync(file('.mp4')).size / 1e6).toFixed(1)} MB`);
  }

  readonly #drawn = new Map<string, Buffer>();
  async #screenPicture(screen: Screen, shot: string): Promise<Buffer> {
    const key = `${screen.w} ${screen.phone === true} ${shot}`;
    let picture = this.#drawn.get(key);
    if (!picture) {
      const { w, h, r } = placed(screen);
      const mask = Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${r}"/></svg>`);
      picture = await sharp(this.#pictures.get(shot)!).resize(w, h).ensureAlpha().composite([{ input: mask, blend: 'dest-in' }]).png({ compressionLevel: 1 }).toBuffer();
      this.#drawn.set(key, picture);
    }
    return picture;
  }

  /** What stands behind and under the screens, once for every caption of a scene. */
  async #grounds(): Promise<Grounds> {
    const page = await this.#browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    const grounds: Grounds = new Map();
    for (const { screens, caption } of this.#cuts.flatMap((cut) => (cut.from ? [cut, cut.from] : [cut]))) {
      const known = grounds.get(screens) ?? new Map<string, Buffer>();
      grounds.set(screens, known);
      if (known.has(caption)) continue;
      const lower = Math.max(...screens.map((screen) => screen.y + placed(screen).h));
      const boxes = screens.map((screen) => {
        const { w, h, r } = placed(screen);
        const edge = screen.phone ? `box-shadow:0 0 0 12px ${INK}` : '';
        return `<i style="left:${screen.x}px;top:${screen.y}px;width:${w}px;height:${h}px;border-radius:${r}px;${edge}"></i>`;
      });
      await page.setContent(`<style>
        ${RUBIK}
        body{margin:0;background:${STAGE};color:${INK};font:500 46px/1.2 'Rubik Tilee';letter-spacing:-.018em}
        i{position:absolute}
        p{position:absolute;left:0;right:0;top:${lower}px;bottom:0;margin:0;display:grid;place-items:center;text-align:center}
      </style>${boxes.join('')}<p><span>${escape(caption)}</span></p>`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      known.set(caption, await page.screenshot());
    }
    await page.close();
    return grounds;
  }

  async #pointers() {
    const arrow = (size: number, ring: boolean) => {
      const tip = 40;
      return `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="110">${ring ? `<circle cx="${tip}" cy="${tip}" r="30" fill="${SPOT}" fill-opacity=".28"/>` : ''}
        <g transform="translate(${tip} ${tip}) scale(${size})"><path d="M0 0v17.2l4.1-3.7 2.7 6.2 3-1.3-2.7-6.1h5.6z" fill="${INK}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></g></svg>`;
    };
    const finger = (r: number, opacity: number) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="${r}" fill="${SPOT}" fill-opacity="${opacity}" stroke="#fff" stroke-width="3"/></svg>`;
    return {
      arrow: { ...(await drawn(arrow(2.3, false))), dx: -40, dy: -40 },
      arrowDown: { ...(await drawn(arrow(2.05, true))), dx: -40, dy: -40 },
      near: { ...(await drawn(finger(24, 0.28))), dx: -50, dy: -50 },
      finger: { ...(await drawn(finger(19, 0.6))), dx: -50, dy: -50 },
    };
  }
}

/**
 * One film (`<name>.mp4`) of parts of others that are recorded already, each softly in place of the one before, with a small
 * one beside it. The small one's picture is the end of its part `picture`, without what is said there.
 */
export function joined(name: string, parts: readonly (readonly [film: string, part: string])[], picture: string): void {
  const SOFT = 0.32;
  const file = (film: string, ending: string) => path.join(OUT, `${film}${ending}`);
  const spans = parts.map(([film, part]) => {
    const span = (JSON.parse(fs.readFileSync(file(film, '.parts.json'), 'utf8')) as Record<string, [number, number]>)[part];
    if (!span) throw new Error(`the film ${film} has no part ${part}`);
    return { film, from: span[0], frames: span[1] - span[0] };
  });
  const shown = parts.findIndex(([, part]) => part === picture);
  const cut = spans.map(({ from, frames }, n) => `[${n}]trim=start_frame=${from}:end_frame=${from + frames},setpts=PTS-STARTPTS,fps=${FPS},settb=1/${FPS}[p${n}]`);
  let at = 0;
  let pictureAt = 0;
  const soft = spans.slice(1).map((_, n) => {
    at += spans[n]!.frames / FPS - SOFT;
    if (n === shown) pictureAt = at - 1;
    return `[${n === 0 ? 'p0' : `x${n}`}][p${n + 1}]xfade=transition=fade:duration=${SOFT}:offset=${at.toFixed(2)}[x${n + 1}]`;
  });
  run('ffmpeg', ['-v', 'error', '-y', ...spans.flatMap(({ film }) => ['-i', file(film, '.mp4')]), '-filter_complex', [...cut, ...soft].join(';'), '-map', `[x${spans.length - 1}]`,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file(name, '.mp4')]);
  run('ffmpeg', ['-v', 'error', '-y', '-i', file(name, '.mp4'), '-vf', `scale=${SMALL_WIDTH}:-2:flags=lanczos`, '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '28', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file(name, '.small.mp4')]);
  run('ffmpeg', ['-v', 'error', '-y', '-ss', pictureAt.toFixed(2), '-i', file(name, '.mp4'), '-frames:v', '1', '-vf', `drawbox=y=${SAID_FROM}:w=iw:h=${HEIGHT - SAID_FROM}:color=${STAGE.replace('#', '0x')}:t=fill,scale=${SMALL_WIDTH}:-2:flags=lanczos`, '-q:v', '5', file(name, '.small.jpg')]);
  console.log(`${name}: ${(at + spans.at(-1)!.frames / FPS).toFixed(1)} s, MP4 ${(fs.statSync(file(name, '.mp4')).size / 1e6).toFixed(1)} MB`);
}

async function drawn(svg: string): Promise<Mark> {
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height, dx: 0, dy: 0 };
}

/** A file as it hangs on the pointer: a sheet and its name. */
async function fileMark(name: string): Promise<Mark> {
  const w = 96 + name.length * 13;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="76"><rect x="2" y="2" width="${w - 4}" height="72" rx="8" fill="#fff" stroke="${INK}" stroke-width="2.5"/>
    <path d="M22 18h18l10 10v30H22z" fill="#e3f1e8" stroke="#1d6b41" stroke-width="2.5" stroke-linejoin="round"/><path d="M28 38h16M28 46h16M36 32v20" stroke="#1d6b41" stroke-width="2.5"/>
    <text x="64" y="46" font-family="system-ui,sans-serif" font-size="23" font-weight="600" fill="${INK}">${escape(name)}</text></svg>`;
  return { ...(await drawn(svg)), dx: 22, dy: 26 };
}

type Mark = { data: Buffer; w: number; h: number; dx: number; dy: number };

function placed(screen: Screen): { w: number; h: number; r: number } {
  const size = screen.page.viewportSize()!;
  return { w: screen.w, h: Math.round((screen.w * size.height) / size.width), r: screen.phone ? 44 : 14 };
}

function mix(from: Buffer, to: Buffer, t: number): Buffer {
  const out = Buffer.allocUnsafe(to.length);
  const part = Math.round(t * 256);
  for (let n = 0; n < out.length; n++) out[n] = from[n]! + (((to[n]! - from[n]!) * part) >> 8);
  return out;
}

function lay(on: Buffer, mark: Mark, at: Point): void {
  const left = Math.round(at.x) + mark.dx;
  const top = Math.round(at.y) + mark.dy;
  for (let y = Math.max(0, -top); y < mark.h && top + y < HEIGHT; y++) {
    for (let x = Math.max(0, -left); x < mark.w && left + x < WIDTH; x++) {
      const s = (y * mark.w + x) * 4;
      const alpha = mark.data[s + 3]!;
      if (alpha === 0) continue;
      const d = ((top + y) * WIDTH + left + x) * 3;
      for (let c = 0; c < 3; c++) on[d + c] = on[d + c]! + Math.round(((mark.data[s + c]! - on[d + c]!) * alpha) / 255);
    }
  }
}

function run(command: string, args: string[]): void {
  const { status, error } = spawnSync(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  if (error) throw error;
  if (status !== 0) throw new Error(`${command} ended with ${status}`);
}
