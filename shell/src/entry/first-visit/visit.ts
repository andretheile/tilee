// The first visit of an account that an invitation made: /welcome, until an AI is connected or the person goes on without
// one. The hub keeps how far it is, so that a reload or another device comes back to it.

import { closeLogin, runs, signIn, whenConnected } from '../../agents/index.ts';
import { held } from '../../parts/held.ts';
import { HubError } from '../../request.ts';
import { ask, kept, whenFirstUp, type FirstVisitChoice } from '../../server/index.ts';
import type { AgentName } from '../../shared/index.ts';

/** The first visit and the account's workspace. */
export const firstVisit = kept('GET /api/onboarding');

/** This page shows /welcome in place of the board; `connected` is the AI whose sign-in ended well there. */
export const welcome = held<{ connected: AgentName | null } | null>(null);

/** From /welcome to the board. */
export function leaveWelcome(): void {
  welcome.set(null);
  if (!runs(signIn.get().login)) closeLogin();
  if (window.location.pathname === '/welcome') {
    window.history.replaceState(null, '', '/');
    window.dispatchEvent(new Event('shell:navigate'));
  }
}

/** Without an answer (the hub busy, or not reached) it is asked for again, as the board waits for it. */
function tryAgain(): void {
  window.setTimeout(() => {
    const { value, error } = firstVisit.get();
    if (value === null && error !== null) void firstVisit.load();
  }, 2000);
}

/** On every page that may have a person. The first answer decides whether /welcome shows; later ones only end it. */
export function followFirstVisit(): void {
  let decided = false;
  firstVisit.subscribe(() => {
    const { value, error } = firstVisit.get();
    if (value === null) {
      decided = false;
      welcome.set(null);
      if (error !== null) tryAgain();
      return;
    }
    if (!decided) {
      decided = true;
      if (value.state === 'agent') welcome.set({ connected: null });
      return;
    }
    // Finished elsewhere (another tab, another device): this page goes to the board, unless it is in the middle of a
    // sign-in or says that one ended well.
    if (value.state === 'done' && welcome.get()?.connected === null && !runs(signIn.get().login)) leaveWelcome();
  });
  whenConnected((agent) => {
    if (welcome.get()) welcome.set({ connected: agent });
  });
  // The answer may be older than the stream (early.ts): how the visit and the workspace went on until then went past it.
  whenFirstUp(() => {
    const { value } = firstVisit.get();
    if (value?.state !== 'done' || value.workspace.state !== 'ready') void firstVisit.again();
  });
}

/** The hub's events know the workspace better than this answer: one that could not be made does not go back to being made. */
async function choose(choice: FirstVisitChoice): Promise<void> {
  const { onboarding } = await ask('PUT /api/onboarding', { body: choice });
  firstVisit.change((now) => ({ ...onboarding, workspace: now.workspace }));
}

/** Keeps the person's choice of the AI. */
export const chooseAi = (agent: AgentName): Promise<void> => choose({ agent });

/** Goes on without an AI: the first visit is over, and the board shows. */
export async function skipWelcome(): Promise<void> {
  try {
    await choose({ skip: true });
  } catch (error) {
    if (!(error instanceof HubError && error.code === 'onboarding_done')) throw error;
  }
  leaveWelcome();
}
