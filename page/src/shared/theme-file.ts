// How a board looks, as its theme.json says it (`ThemeFile`), and what can be chosen for each part of it.

import type { LookCss, LookParts } from './parts.ts';

type ThemeMode = 'auto' | 'light' | 'dark';
export type ThemeFont = 'atelier' | 'system' | 'serif' | 'mono' | 'rounded' | 'plain';
export type ThemeDensity = 'comfortable' | 'compact';
export type ThemeToday = 'headline' | 'card';
export type ThemeChat = 'bar' | 'float';
/** What the free places of a look with a pattern show in the place of the one from the board's name; `none`: plain tiles. */
export const THEME_PATTERNS = ['arches', 'leaves', 'diamonds', 'checks', 'none'] as const;
export type ThemePattern = (typeof THEME_PATTERNS)[number];

/** Style presets, in the order the Look settings offer them, every one of them. */
export const THEME_STYLES = ['tilee', 'day', 'glaze', 'leaf', 'lines', 'terminal', 'calm', 'atelier', 'clean', 'paper', 'contrast', 'soft', 'neon'] as const;
export type ThemeStyle = (typeof THEME_STYLES)[number];
/**
 * Ready-made variants of a look: its colours, accent, corners, font and shadow in another way, each of
 * them a fixed preset (theme.ts, STYLE_VARIANTS says which look has which). The six of `day` have the
 * names of the styles from before it, whose presets they are.
 */
export const THEME_VARIANTS = ['calm', 'atelier', 'clean', 'paper', 'soft', 'neon', 'mint', 'butter', 'sky', 'stone', 'green', 'amber', 'blue'] as const;
export type ThemeVariant = (typeof THEME_VARIANTS)[number];
/** Colour plates: a fixed list of palettes for light and dark, never free colours. */
export const THEME_PALETTES = ['travertine', 'alabaster', 'linen', 'sage', 'slate', 'clay'] as const;
export type ThemePalette = (typeof THEME_PALETTES)[number];
export type ThemeFontSize = 'small' | 'medium' | 'large' | 'xlarge';
/** Background gradients, drawn with CSS only. */
export const GRADIENT_PRESETS = ['travertine', 'terracotta', 'moss', 'mist', 'ember', 'meadow', 'dusk', 'aurora'] as const;
export type GradientPreset = (typeof GRADIENT_PRESETS)[number];

/** What is behind the tiles. `dim` (0 to 0.7) and `blur` (0 to 24 px) are optional. */
export type ThemeBackground =
  | { kind: 'none' }
  | { kind: 'gradient'; preset: GradientPreset; dim?: number; blur?: number }
  | { kind: 'image'; dim?: number; blur?: number };

/** The colours of a look, for light or for dark, and how a tile stands out from the page. */
export interface Palette {
  bg: string;
  surface: string;
  fg: string;
  muted: string;
  border: string;
  danger: string;
  warning: string;
  success: string;
  /** The tile shadow, or `none`. */
  shadow: string;
}

/** What a look of a person's own is drawn from: values that the hub checked, none of them text from the look's file. */
interface OwnLookValues {
  light: Palette;
  dark: Palette;
  accent: { light: string; dark: string };
  radius: number;
  font: ThemeFont;
  parts?: LookParts;
  /** For its owner alone: a visitor's page is given none. */
  css?: LookCss;
}

/**
 * The colours of the tiles, in a look that gives each tile one of its own (looks.ts, `paints`). `mix`: another seven than
 * the look's. `of`: which of them a tile (`todo`, `@sam/chores`) or a folder (`folder:trip`) has, from 1, where the person
 * chose it.
 */
export interface ThemePaints {
  mix?: string[];
  of?: Record<string, number>;
}

/**
 * theme.json, as validated. `variant`, `palette`, `accent`, `paints`, `radius`, `font`, `parts` and `css`
 * are left out when the file does not set them: the style's own value applies then, and an explicit
 * one wins over it. So are `today` and `chat`, which only some looks let the person choose (looks.ts,
 * `adjusts`); in the others they say nothing.
 */
export interface ThemeFile {
  version: 1;
  mode: ThemeMode;
  style: ThemeStyle;
  /** One of the style's own ready-made variants. */
  variant?: ThemeVariant;
  /** Today as the board's headline, or on a card above the tiles. */
  today?: ThemeToday;
  /** The button of the chat in the top bar, or floating at the foot of the screen. */
  chat?: ThemeChat;
  /** Another pattern than the one from the board's name, or none, in a look that has one (looks.ts, `mosaic`). */
  pattern?: ThemePattern;
  palette?: ThemePalette;
  accent?: string;
  paints?: ThemePaints;
  radius?: number;
  font?: ThemeFont;
  /** How parts of the look are drawn, over what the look itself says of them. */
  parts?: LookParts;
  /** CSS of the person's own, in the place of the look's. An empty one leaves that out. */
  css?: LookCss;
  /** A look of the person's own, `looks/<name>.json`, laid over `style` in the place of a variant. Only its owner is told the name. */
  look?: string;
  /** What that look is drawn from, as the hub read its file. The hub sends it with the theme, and it is never written into theme.json. */
  wears?: OwnLookValues;
  fontSize: ThemeFontSize;
  density: ThemeDensity;
  background: ThemeBackground;
  /** 0.6 to 1: how solid tiles are over a background. */
  tileOpacity: number;
}
