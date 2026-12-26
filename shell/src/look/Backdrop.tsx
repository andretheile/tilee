// What is behind the tiles: one of the gradient presets, drawn with
// CSS that lives here (theme.json only names it), or the user's own picture from the widget origin.
// `dim` lays the page colour over it, `blur` blurs it. Nothing of this reaches a widget.

import { useLayoutEffect, useState } from 'react';
import { DEFAULT_THEME, STYLE_LOOKS, type GradientPreset, type ThemeBackground, type ThemeTokens } from '../shared/index.ts';
import { useApplyTheme, useThemeTokens } from '../parts/hooks.ts';
import { lite } from '../parts/lite.ts';

type Scheme = 'light' | 'dark';

/** The gradient presets, light and dark. Soft colour fields on a quiet base, so text plates read on them. */
export const GRADIENTS: Record<GradientPreset, Record<Scheme, string>> = {
  travertine: {
    light:
      'radial-gradient(65% 55% at 14% 10%, #e5dcd0 0%, transparent 72%), radial-gradient(60% 55% at 88% 88%, #dcd4c6 0%, transparent 72%), linear-gradient(165deg, #f2eee7, #e7e1d7)',
    dark:
      'radial-gradient(65% 55% at 14% 10%, #2a241d 0%, transparent 72%), radial-gradient(60% 55% at 88% 88%, #211d18 0%, transparent 72%), linear-gradient(165deg, #161411, #0f0e0c)',
  },
  terracotta: {
    light:
      'radial-gradient(65% 55% at 12% 10%, #ecc7b4 0%, transparent 72%), radial-gradient(60% 60% at 90% 88%, #e8d8c4 0%, transparent 72%), linear-gradient(160deg, #f4eae2, #ece3d8)',
    dark:
      'radial-gradient(65% 55% at 12% 10%, #4d2217 0%, transparent 72%), radial-gradient(60% 60% at 90% 88%, #342117 0%, transparent 72%), linear-gradient(160deg, #191210, #120f0d)',
  },
  moss: {
    light:
      'radial-gradient(60% 55% at 12% 12%, #d3dfd2 0%, transparent 70%), radial-gradient(60% 60% at 90% 86%, #dce2d2 0%, transparent 70%), linear-gradient(160deg, #edf0e9, #e4e9e1)',
    dark:
      'radial-gradient(60% 55% at 12% 12%, #1d3324 0%, transparent 70%), radial-gradient(60% 60% at 90% 86%, #202c20 0%, transparent 70%), linear-gradient(160deg, #101611, #0d110e)',
  },
  mist: {
    light:
      'radial-gradient(70% 60% at 20% 0%, #dfe7f2 0%, transparent 70%), radial-gradient(60% 60% at 100% 100%, #e7e2ef 0%, transparent 70%), linear-gradient(180deg, #f2f4f7, #eceef2)',
    dark:
      'radial-gradient(70% 60% at 20% 0%, #1e2633 0%, transparent 70%), radial-gradient(60% 60% at 100% 100%, #231f2c 0%, transparent 70%), linear-gradient(180deg, #0e1014, #111216)',
  },
  ember: {
    light:
      'radial-gradient(65% 55% at 8% 8%, #ffd2bd 0%, transparent 70%), radial-gradient(60% 60% at 92% 92%, #ffe1a1 0%, transparent 70%), linear-gradient(160deg, #fbebe3, #fdf2e0)',
    dark:
      'radial-gradient(65% 55% at 8% 8%, #6b1f12 0%, transparent 70%), radial-gradient(60% 60% at 92% 92%, #6b3e08 0%, transparent 70%), linear-gradient(160deg, #170b08, #1a1006)',
  },
  meadow: {
    light:
      'radial-gradient(60% 55% at 12% 12%, #e0f4bd 0%, transparent 70%), radial-gradient(60% 60% at 92% 85%, #c2ebd3 0%, transparent 70%), linear-gradient(160deg, #f3f8e6, #e8f5ed)',
    dark:
      'radial-gradient(60% 55% at 12% 12%, #2f4a14 0%, transparent 70%), radial-gradient(60% 60% at 92% 85%, #0f4a35 0%, transparent 70%), linear-gradient(160deg, #0c140a, #08140f)',
  },
  dusk: {
    light:
      'radial-gradient(70% 60% at 88% 8%, #ffcfb3 0%, transparent 70%), radial-gradient(60% 60% at 8% 95%, #e2c4f5 0%, transparent 70%), linear-gradient(180deg, #f5e8f2, #fbe4d4)',
    dark:
      'radial-gradient(70% 60% at 88% 8%, #7a2f45 0%, transparent 70%), radial-gradient(60% 60% at 8% 95%, #3b1f63 0%, transparent 70%), linear-gradient(180deg, #160f24, #24121c)',
  },
  aurora: {
    light:
      'radial-gradient(60% 55% at 10% 8%, #b6efd9 0%, transparent 70%), radial-gradient(55% 55% at 90% 10%, #d2c8ff 0%, transparent 70%), radial-gradient(70% 60% at 60% 105%, #b9e0ff 0%, transparent 72%), linear-gradient(160deg, #edf6f3, #f0eefa)',
    dark:
      'radial-gradient(60% 55% at 10% 8%, #0f5a4a 0%, transparent 70%), radial-gradient(55% 55% at 90% 10%, #3b2a7a 0%, transparent 70%), radial-gradient(70% 60% at 60% 105%, #10406b 0%, transparent 72%), linear-gradient(160deg, #07131a, #0d0b1c)',
  },
};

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
  const image = lite || STYLE_LOOKS[tokens.style].own?.includes('background') ? null : backdropImage(background, tokens.mode, pictureUrl);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (image) root.dataset.backdrop = ownLook ? 'image' : background.kind;
    else delete root.dataset.backdrop;
    return () => {
      delete root.dataset.backdrop;
    };
  }, [image, background.kind, ownLook]);
  if (!image || background.kind === 'none') return null;
  const blur = Math.min(24, Math.max(0, background.blur ?? 0));
  const dim = Math.min(0.7, Math.max(0, background.dim ?? 0));
  const style = {
    background: image,
    filter: blur > 0 ? `blur(${blur}px)` : undefined,
    // A blurred edge would show the page through; the layer reaches past the window instead.
    inset: blur > 0 ? `${-blur * 2}px` : undefined,
    '--dim': dim,
  } as React.CSSProperties;
  return <div className="board-backdrop" data-kind={background.kind} data-preset={background.kind === 'gradient' ? background.preset : undefined} aria-hidden="true" style={style} />;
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
