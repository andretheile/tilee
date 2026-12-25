// A theme as the page writes it (theme.json), for the Look settings and the question at the start.

import { DEFAULT_THEME, lookOf, STYLE_LOOKS, type ThemeBackground, type ThemeChat, type ThemeFile, type ThemeStyle, type ThemeToday, type ThemeVariant } from './shared/index.ts';

/**
 * A theme as it is written: the style always, also the default's (a chosen style
 * survives a later change of the default); variant, today, chat, pattern, palette, accent, radius and
 * font only when chosen; the background without empty fields.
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
  if (theme.radius !== undefined) out.radius = theme.radius;
  if (theme.font !== undefined) out.font = theme.font;
  return out;
}

const OWN = { palette: undefined, accent: undefined, radius: undefined, font: undefined };

/** The theme with another style, which brings its own colours, layout, accent, corners and font: choosing one starts from them. */
export function withStyle(theme: ThemeFile, style: ThemeStyle): ThemeFile {
  return tidyTheme({ ...theme, ...OWN, style, variant: undefined, today: undefined, chat: undefined, pattern: undefined });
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

/** The person changed something of the look itself: a variant, its layout, its pattern, a colour, the font, the corners. */
export function isAdjusted(theme: ThemeFile): boolean {
  const own = withStyle(theme, lookStyle(theme));
  return JSON.stringify(tidyTheme(theme)) !== JSON.stringify(own);
}

/** The board looks as a new one does: nobody has chosen a style, a colour or a background. Light or dark, the text's size and the spacing say nothing about that. */
export function isStandardLook(theme: ThemeFile): boolean {
  const { variant, today, chat, pattern, palette, accent, radius, font, background, tileOpacity, style } = theme;
  const gradient = (of: ThemeBackground) => (of.kind === 'gradient' ? of.preset : of.kind);
  return (
    style === DEFAULT_THEME.style &&
    [variant, today, chat, pattern, palette, accent, radius, font].every((value) => value === undefined) &&
    tileOpacity === DEFAULT_THEME.tileOpacity &&
    gradient(background) === gradient(DEFAULT_THEME.background)
  );
}
