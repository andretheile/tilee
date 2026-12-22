// A theme as the page writes it (theme.json), for the Look settings and the question at the start.

import { DEFAULT_THEME, type ThemeBackground, type ThemeFile, type ThemeStyle } from '@tilee/hub/shared';

/**
 * A theme as it is written: the style always, also the default's (a chosen style
 * survives a later change of the default); palette, accent, radius and font only when chosen; the
 * background without empty fields.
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
  if (theme.palette !== undefined) out.palette = theme.palette;
  if (theme.accent !== undefined) out.accent = theme.accent;
  if (theme.radius !== undefined) out.radius = theme.radius;
  if (theme.font !== undefined) out.font = theme.font;
  return out;
}

/** The theme with another style, which brings its own colour plate, accent, corners and font: choosing one starts from them. */
export function withStyle(theme: ThemeFile, style: ThemeStyle): ThemeFile {
  return tidyTheme({ ...theme, style, palette: undefined, accent: undefined, radius: undefined, font: undefined });
}

/** The board looks as a new one does: nobody has chosen a style, a colour or a background. Light or dark, the text's size and the spacing say nothing about that. */
export function isStandardLook(theme: ThemeFile): boolean {
  const { palette, accent, radius, font, background, tileOpacity, style } = theme;
  const gradient = (of: ThemeBackground) => (of.kind === 'gradient' ? of.preset : of.kind);
  return (
    style === DEFAULT_THEME.style &&
    [palette, accent, radius, font].every((value) => value === undefined) &&
    tileOpacity === DEFAULT_THEME.tileOpacity &&
    gradient(background) === gradient(DEFAULT_THEME.background)
  );
}
