// What the hub tells every page about itself (`GET /api/signin/options`): the app's name, how one signs
// in, which texts of the operator there are. Asked for once and shared by every part of the page. It is
// nobody's own, so it stays when the person signs out.

import { useSyncExternalStore } from 'react';
import type { SigninOptions } from './api.ts';
import { ask } from './ask.ts';
import { useOf } from './kept.ts';

/** What the app is called while the server has no other name for it (APP_NAME), and until the page knows. */
const DEFAULT_APP_NAME = 'Tilee'; // i18n-ignore

let known: SigninOptions | null = null;
let asking: Promise<SigninOptions> | null = null;
let tried = false;
const listeners = new Set<() => void>();

/**
 * `GET /api/signin/options`. A request already on its way is shared by whoever asks meanwhile, so
 * that a page and its foot that ask together ask once; every answer is kept for the foot.
 */
export function askSigninOptions(): Promise<SigninOptions> {
  tried = true;
  asking ??= ask('GET /api/signin/options')
    .then((answer) => {
      known = answer;
      for (const listener of listeners) listener();
      return answer;
    })
    .finally(() => {
      asking = null;
    });
  return asking;
}

/** Asks for the sign-in options once in this page's life, unless some part of the page asked already. */
export function askSigninOptionsOnce(): void {
  if (!tried) askSigninOptions().catch(() => {});
}

/** The last answer of `GET /api/signin/options` in this page's life, or null before one. */
export const knownSigninOptions = (): SigninOptions | null => known;

export function subscribeSigninOptions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The same in a component, which does not ask for it; null while it does not want to know. */
export const useSigninOptions = (wanted = true): SigninOptions | null => useSyncExternalStore(subscribeSigninOptions, () => (wanted ? known : null));

/** What one thing in them comes to: only when that is another one is the component drawn again. */
export const useOfSigninOptions = <P>(pick: (options: SigninOptions | null) => P): P => useOf({ subscribe: subscribeSigninOptions, get: knownSigninOptions }, pick);

/**
 * APP_NAME as the sign-in options last said it, for the brand of the pages without a session (AuthLayout): the default name
 * until a page of this visit has loaded them. It asks for nothing: whatever asks for the options (the sign-in page, the
 * foot, the operator's texts, the help) keeps them here, so every page names the product from the same answer.
 */
export const useAppName = (): string => useOfSigninOptions((options) => options?.appName || DEFAULT_APP_NAME);
