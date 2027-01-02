// A theme as the page writes it (theme.json), for the Look settings and the question at the start.

import type { OwnLook } from '../server/index.ts';
import { DEFAULT_THEME, lookOf, STYLE_LOOKS, type LookSetting, type ThemeBackground, type ThemeChat, type ThemeFile, type ThemeStyle, type ThemeToday, type ThemeVariant } from '../shared/index.ts';

/**
 * A theme as it is written: the style always, also the default's (a chosen style
 * survives a later change of the default); variant, today, chat, pattern, palette, accent, paints, radius,
 * font, parts, CSS and a look of one's own only when chosen, the last with what it is drawn from; the background
 * without empty fields.
 */
export function tidyTheme(theme: ThemeFile): ThemeFile {
  const out: ThemeFile = {
    version: 1,
    mode: theme.mode,
    style: theme.style,
    fontSize: theme.fontSize,
    density: theme.density,
    background: theme.background,
    tileOpacity: theme.tileOpacity,
  };
  if (theme.variant !== undefined) out.variant = theme.variant;
  if (theme.today !== undefined) out.today = theme.today;
  if (theme.chat !== undefined) out.chat = theme.chat;
  if (theme.pattern !== undefined) out.pattern = theme.pattern;
  if (theme.palette !== undefined) out.palette = theme.palette;
  if (theme.accent !== undefined) out.accent = theme.accent;
  if (theme.paints !== undefined) out.paints = theme.paints;
  if (theme.radius !== undefined) out.radius = theme.radius;
  if (theme.font !== undefined) out.font = theme.font;
  if (theme.parts !== undefined) out.parts = theme.parts;
  if (theme.css !== undefined) out.css = theme.css;
  if (theme.look !== undefined) out.look = theme.look;
  if (theme.wears !== undefined) out.wears = theme.wears;
  return out;
}

/** What the hub is sent of a theme: a look of one's own by its name, since the hub reads its colours from the look's file. */
export const sentTheme = (theme: ThemeFile): ThemeFile => tidyTheme({ ...theme, wears: undefined });

const NO_LOOK = { look: undefined, wears: undefined };
const OWN = { palette: undefined, accent: undefined, radius: undefined, font: undefined, parts: undefined, css: undefined, ...NO_LOOK };

/**
 * The theme with another style, which brings its own colours, layout, accent, corners and font: choosing one starts from them.
 * The tiles' own colours wait for the look that shows them, and go when that one is chosen again.
 */
export function withStyle(theme: ThemeFile, style: ThemeStyle): ThemeFile {
  return tidyTheme({ ...theme, ...OWN, style, variant: undefined, today: undefined, chat: undefined, pattern: undefined, paints: style === theme.style && STYLE_LOOKS[style].paints ? undefined : theme.paints });
}

/** The look whose card is chosen in the settings: for a style from before the looks, the one it is a variant of now. */
export const lookStyle = ({ style }: Pick<ThemeFile, 'style'>): ThemeStyle => STYLE_LOOKS[style].variantOf ?? style;

/** The variant of that look; undefined for the look's own. */
export const chosenVariant = ({ style, variant }: Pick<ThemeFile, 'style' | 'variant'>): ThemeVariant | undefined => (STYLE_LOOKS[style].variantOf ? (style as ThemeVariant) : variant);

interface Layout {
  today: ThemeToday;
  chat: ThemeChat;
}

/** Where Today and the chat are, chosen or not. */
export function layoutOf(theme: ThemeFile): Layout {
  const { today, chat } = lookOf(theme);
  return { today: today === undefined ? 'card' : 'headline', chat: chat === 'bar' ? 'bar' : 'float' };
}

/** Another variant, which brings its own colours, accent, corners and font. The layout stays as it is. */
export function withVariant(theme: ThemeFile, variant: ThemeVariant | undefined): ThemeFile {
  return written({ ...theme, ...OWN, style: lookStyle(theme), variant }, layoutOf(theme));
}

/**
 * A look of the person's own, which is chosen as a variant of the look it is laid over: where that one
 * shows, the layout stays as it is. The page takes the look's colour, which a gradient of Tilee's would
 * hide, so the gradient goes; a picture of the person's own stays.
 */
export function withLook(theme: ThemeFile, { name, base, wears }: OwnLook): ThemeFile {
  const layout = layoutOf(lookStyle(theme) === base ? theme : withStyle(theme, base));
  const background: ThemeBackground = theme.background.kind === 'gradient' ? { kind: 'none' } : theme.background;
  return written({ ...theme, ...OWN, style: base, variant: undefined, pattern: undefined, look: name, wears, background }, layout);
}

/**
 * A look to try that the board does not have, one of the gallery: `take` puts it among the person's own and has the
 * board wear it, with this as its theme.
 */
export interface OfferedLook {
  look: OwnLook;
  take: (theme: ThemeFile) => Promise<void>;
}

/** The theme once its look of one's own is gone: the look below it, with what the person adjusted. */
export const withoutLook = (theme: ThemeFile): ThemeFile => tidyTheme({ ...theme, ...NO_LOOK });

/**
 * The look that the board had before the server gave every board the standard one, as the person had adjusted it. What is no
 * part of a look stays as it is now.
 */
export function backTo(before: ThemeFile, { mode, fontSize, density, paints }: ThemeFile): ThemeFile {
  return tidyTheme({ ...before, mode, fontSize, density, paints });
}

/** Another place for Today or for the chat; the colours and everything else stay. */
export function withLayout(theme: ThemeFile, change: Partial<Layout>): ThemeFile {
  return written({ ...theme, style: lookStyle(theme), variant: chosenVariant(theme) }, { ...layoutOf(theme), ...change });
}

/**
 * A look, its variant and its layout as theme.json says them. A variant of Calm with Today on a card is
 * the style from before the looks: the file names that one, so that a board that has it stays as it is
 * and one that comes back to it looks as it did.
 */
function written(theme: ThemeFile, layout: Layout): ThemeFile {
  const earlier = theme.variant as ThemeStyle | undefined;
  const style = layout.today === 'card' && earlier !== undefined && STYLE_LOOKS[earlier]?.variantOf === theme.style ? earlier : theme.style;
  const out: ThemeFile = { ...theme, style, today: undefined, chat: undefined };
  if (style !== theme.style) out.variant = undefined;
  if (!STYLE_LOOKS[style].adjusts) return tidyTheme(out);
  const own = layoutOf(out);
  if (layout.today !== own.today) out.today = layout.today;
  if (layout.chat !== own.chat) out.chat = layout.chat;
  return tidyTheme(out);
}

/** The look that shows, Tilee's or the person's own, without what the person adjusted. What they set under "Advanced looks" stays. */
export function unadjusted(theme: ThemeFile): ThemeFile {
  const { look, wears, parts, css } = theme;
  return tidyTheme({ ...withStyle(theme, lookStyle(theme)), look, wears, parts, css });
}

/** The theme without parts and CSS but those of its look. */
export const withoutAdvanced = (theme: ThemeFile): ThemeFile => tidyTheme({ ...theme, parts: undefined, css: undefined });

/** The person changed something of the look itself: a variant, its layout, its pattern, a colour, the font, the corners. */
export function isAdjusted(theme: ThemeFile): boolean {
  return JSON.stringify(tidyTheme(theme)) !== JSON.stringify(unadjusted(theme));
}

/** Whether a look leaves a setting to the person; one that it brings itself is not offered. */
export const leavesOpen = ({ style }: ThemeFile, setting: LookSetting): boolean => !STYLE_LOOKS[style].own?.includes(setting);

/** The board looks as a new one does: nobody has chosen a style, a colour or a background. Light or dark, the text's size and the spacing say nothing about that. */
export function isStandardLook(theme: ThemeFile): boolean {
  const { variant, look, today, chat, pattern, palette, accent, paints, radius, font, parts, css, background, tileOpacity, style } = theme;
  const gradient = (of: ThemeBackground) => (of.kind === 'gradient' ? of.preset : of.kind);
  return (
    style === DEFAULT_THEME.style &&
    [variant, look, today, chat, pattern, palette, accent, paints, radius, font, parts, css].every((value) => value === undefined) &&
    tileOpacity === DEFAULT_THEME.tileOpacity &&
    gradient(background) === gradient(DEFAULT_THEME.background)
  );
}
