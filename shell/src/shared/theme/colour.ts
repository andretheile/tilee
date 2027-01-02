// Arithmetic with colours: hex, sRGB and OKLCH, the contrast of two colours, and the shade of one that reads on others.

/** Expands `#abc` to `#aabbcc` and lower-cases. Returns null for anything that is not a hex colour. */
export function normalizeHexColor(value: string): string | null {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
  if (short) {
    const [, r, g, b] = short;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

export type Rgb = [number, number, number];

/** 0..1 per channel. */
export function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
}

export function rgbToHex(rgb: Rgb): string {
  return `#${rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** WCAG 2 relative luminance. */
function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two hex colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** sRGB hex to OKLCH (L 0..1, C, h in radians). */
export function toOklch(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

/** OKLCH to linear sRGB, which may be outside 0..1. */
function oklchToLinear(L: number, C: number, h: number): Rgb {
  const A = C * Math.cos(h);
  const B = C * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** The colour at lightness L with hue h, with as much of chroma C as fits in sRGB. */
export function fromOklch(L: number, C: number, h: number): string {
  const inGamut = (rgb: Rgb) => rgb.every((c) => c >= -1e-6 && c <= 1 + 1e-6);
  let chroma = C;
  if (!inGamut(oklchToLinear(L, chroma, h))) {
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(L, mid, h))) lo = mid;
      else hi = mid;
    }
    chroma = lo;
  }
  return rgbToHex(oklchToLinear(L, chroma, h).map((c) => fromLinear(Math.min(1, Math.max(0, c)))) as Rgb);
}

/**
 * `color`, or the nearest shade of it (same hue, lighter or darker in OKLCH) that has at least `min`
 * contrast with every colour in `against`. Text colours move darker in light mode, lighter in dark.
 */
export function ensureContrast(color: string, against: readonly string[], min: number, direction: 'darker' | 'lighter'): string {
  const passes = (c: string) => against.every((bg) => contrastRatio(c, bg) >= min);
  if (passes(color)) return color;
  const [L, C, h] = toOklch(color);
  let near = L;
  let far = direction === 'darker' ? 0 : 1;
  if (!passes(fromOklch(far, C, h))) return direction === 'darker' ? '#000000' : '#ffffff';
  for (let i = 0; i < 30; i++) {
    const mid = (near + far) / 2;
    if (passes(fromOklch(mid, C, h))) far = mid;
    else near = mid;
  }
  return fromOklch(far, C, h);
}

/** A solid colour mixed over another, as `rgb(... / alpha)` over `under` paints it. */
export function over(top: string, alpha: number, under: Rgb): string {
  const rgb = hexToRgb(top);
  return rgbToHex(rgb.map((c, i) => alpha * c + (1 - alpha) * (under[i] ?? 0)) as Rgb);
}

/** `rgb(r g b / alpha)` for a hex colour. */
export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex).map((c) => Math.round(c * 255));
  return `rgb(${r} ${g} ${b} / ${alpha})`;
}

/**
 * Text colour on the accent, as `clean` has always chosen it: white while it keeps a 3:1 contrast
 * (what people expect on saturated colours), dark on light accents such as yellow.
 */
export function accentForeground(accent: string): string {
  const onWhite = 1.05 / (relativeLuminance(accent) + 0.05);
  return onWhite >= 3 ? '#ffffff' : '#111113';
}
