// What is behind the tiles: one of the gradient presets, drawn with
// CSS that lives here (theme.json only names it), or the user's own picture from the widget origin.
// `dim` lays the page colour over it, `blur` blurs it. Nothing of this reaches a widget.

import { useLayoutEffect, useState } from 'react';
import { DEFAULT_THEME, pageFill, STYLE_LOOKS, type ThemeBackground, type ThemeTokens } from '../shared/index.ts';
import { showPageEdge, useApplyTheme, useThemeTokens } from '../parts/hooks.ts';
import { lite } from '../parts/lite.ts';
import { GRADIENT_EDGES, GRADIENTS, type Scheme } from './gradients.ts';

/** The CSS background of a theme's background, or null when nothing is shown. */
function backdropImage(background: ThemeBackground, scheme: Scheme, pictureUrl: string | null): string | null {
  if (background.kind === 'gradient') return GRADIENTS[background.preset]?.[scheme] ?? null;
  // The address is the hub's own signed one; quoted so that nothing in it can end the url().
  if (background.kind === 'image' && pictureUrl) return `url(${JSON.stringify(pictureUrl)}) center / cover no-repeat`;
  return null;
}

interface BackdropProps {
  background: ThemeBackground;
  tokens: ThemeTokens;
  /** The user's picture, when there is one. */
  pictureUrl: string | null;
  /** The board wears a look of the person's own, whose text colours nobody has measured on the gradients: it gets the plates of a picture there too. */
  ownLook: boolean;
}

/** The layer behind the page, never in lite nor in a look that brings its own background. It marks the root while it shows, so text on the page gets plates. */
export function Backdrop({ background, tokens, pictureUrl, ownLook }: BackdropProps) {
  // The person's own choice lies over what the look fills the page with.
  const fill = background.kind === 'none' ? pageFill(tokens) : null;
  const image = lite || STYLE_LOOKS[tokens.style].own?.includes('background') ? null : (fill?.css ?? backdropImage(background, tokens.mode, pictureUrl));
  const blur = background.kind === 'none' ? 0 : Math.min(24, Math.max(0, background.blur ?? 0));
  const dim = background.kind === 'none' ? 0 : Math.min(0.7, Math.max(0, background.dim ?? 0));
  // What is around the page goes on in the gradient's own colour, under the same dimming; beside a picture it is the page's.
  const edge = image && fill ? fill.edge : image && background.kind === 'gradient' ? `color-mix(in srgb, var(--board-bg) ${dim * 100}%, ${GRADIENT_EDGES[background.preset][tokens.mode]})` : null;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (image) root.dataset.backdrop = ownLook || fill ? 'image' : background.kind;
    else delete root.dataset.backdrop;
    if (edge) root.style.setProperty('--page-edge', edge);
    showPageEdge();
    return () => {
      delete root.dataset.backdrop;
      root.style.removeProperty('--page-edge');
    };
  }, [image, background.kind, ownLook, fill !== null, edge]);
  if (!image) return null;
  const style = {
    background: image,
    filter: blur > 0 ? `blur(${blur}px)` : undefined,
    // A blurred edge would show the page through; the layer reaches past the window instead.
    inset: blur > 0 ? `${-blur * 2}px` : undefined,
    '--dim': dim,
    '--out': blur > 0 ? `${blur * 2}px` : undefined,
  } as React.CSSProperties;
  return <div className="board-backdrop" data-kind={fill ? 'look' : background.kind} data-preset={background.kind === 'gradient' ? background.preset : undefined} aria-hidden="true" style={style} />;
}

/**
 * The standard look, its background included, on a page that shows no board's look: opened directly
 * or reloaded, or reached from another page that shows the standard look. Decided once, when the page
 * opens: reached from a board inside the page, it keeps that board's look.
 */
export function StandardLookUnlessBoard() {
  const [standard] = useState(() => {
    const root = document.documentElement.dataset;
    return root.style === undefined || root.standard !== undefined;
  });
  return standard ? <StandardLook /> : null;
}

/** The standard look, applied to the page, and its background. */
function StandardLook() {
  const tokens = useThemeTokens(undefined);
  useApplyTheme(tokens, true, true);
  return <StandardBackdrop tokens={tokens} />;
}

/** The standard look's background, behind a page that has no board of its own. */
export function StandardBackdrop({ tokens }: { tokens: ThemeTokens }) {
  return <Backdrop background={DEFAULT_THEME.background} tokens={tokens} pictureUrl={null} ownLook={false} />;
}
