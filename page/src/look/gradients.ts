// The gradient presets as CSS, and the colour of each at its upper edge.

import type { GradientPreset } from '../shared/index.ts';

export type Scheme = 'light' | 'dark';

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

/**
 * The mean colour of each gradient's first 40 pixels on a phone, for what is around the page: an iPhone's clock stands on
 * it, and a page pulled down shows it. e2e/tests/home-screen.spec.ts says when one no longer fits its gradient.
 */
export const GRADIENT_EDGES: Record<GradientPreset, Record<Scheme, string>> = {
  travertine: { light: '#ede7df', dark: '#1c1914' },
  terracotta: { light: '#f1dfd3', dark: '#281712' },
  moss: { light: '#e5ebe2', dark: '#131d16' },
  mist: { light: '#eaeff5', dark: '#141920' },
  ember: { light: '#fce5d8', dark: '#2f110b' },
  meadow: { light: '#edf7dc', dark: '#15220d' },
  dusk: { light: '#f8e0dd', dark: '#371a2f' },
  aurora: { light: '#d7e8ef', dark: '#162c3f' },
};
