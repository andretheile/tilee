// Where the account's workspace is, for the offer of the First steps card and the mark in the page's head.

import { useServerOptions } from '../../parts/Foot.tsx';
import { useKept, type FirstVisit, type Me, type SigninOptions, type WorkspacePairing, type WorkspaceSetup, type WorkspaceStatus } from '../../server/index.ts';
import { offersOwnWorkspace } from '../../words/settings-place.ts';
import { useWorkspace } from '../../workspace/index.ts';
import { account } from '../account.ts';
import { ownWorkspace } from '../own-workspace.ts';
import { firstVisit } from './visit.ts';

/**
 * Where the account's workspace is, for the offer:
 * - `ready`: it has connected; `own`, it runs on the person's own computer;
 * - `making`: the server makes it (the strip of /welcome says how far it is);
 * - `waiting`: a token of the person's own was made, and no workspace has connected with it yet;
 * - `ask`, `full`: the board is on the hub, and the server makes workspaces on request, with a place
 *   left or without; `failed`, a request of the account ended without a workspace;
 * - `own-only`: the board is on the hub, and the server takes workspaces on people's own computers only;
 * - `none`: the board is on the hub, and the server offers this account no way to a workspace;
 * - `loading`: not known yet.
 */
export type WorkspaceStep =
  | { kind: 'ready'; own: boolean }
  | { kind: 'making'; setup: WorkspaceSetup }
  | { kind: 'waiting' }
  | { kind: 'ask' | 'full'; failed: boolean }
  | { kind: 'own-only' | 'none' | 'loading' };

interface Known {
  me: Me | null;
  visit: FirstVisit | null;
  pairing: WorkspacePairing | null;
  options: SigninOptions | null;
}

/** Where the workspace is, from the account's mode, the first visit's view and the pairing. */
function workspaceStep(runner: WorkspaceStatus | null, known: Known): WorkspaceStep {
  const { me, visit, pairing, options } = known;
  const mode = me?.workspaceMode ?? null;
  const seen = Boolean(runner?.online || runner?.lastSeen);
  const setup = visit?.workspace ?? null;
  if (mode === null) return { kind: 'loading' };
  // Only a runner that connected says so: right after a token was made, the first visit's view may still be the hub's.
  if (mode === 'byo') return seen ? { kind: 'ready', own: true } : { kind: 'waiting' };
  if (mode === 'provisioned') {
    if (!setup) return { kind: 'loading' };
    // `ready` without a job and without a runner is what the hub says of a board on the hub: an account
    // that has just asked for a workspace, before its first visit's view is asked again.
    if (setup.state === 'ready' && (seen || setup.requestedAt !== null)) return { kind: 'ready', own: false };
    if (setup.state === 'ready' || setup.state === 'none') {
      return { kind: 'making', setup: { ...setup, state: 'queued', requestedAt: pairing?.request?.requestedAt ?? setup.requestedAt } };
    }
    return { kind: 'making', setup };
  }
  // The board is on the hub.
  const serverMode = options?.workspaceMode;
  if (!serverMode) return { kind: 'loading' };
  if (!offersOwnWorkspace(known)) return { kind: 'none' };
  if (!pairing) return { kind: 'loading' };
  const failed = setup?.state === 'failed';
  if (pairing.managedAvailable) return { kind: pairing.managedSlotsLeft > 0 ? 'ask' : 'full', failed };
  return { kind: 'own-only' };
}

/** The server is making the account's workspace: asked for, and its create has not failed. */
export const beingMade = (step: WorkspaceStep): boolean => step.kind === 'making' && step.setup.state !== 'failed';

/** `loading` also while it is not `wanted`: then nothing of it is asked for, nor drawn again. */
export function useWorkspaceStep(wanted = true): WorkspaceStep {
  const [me, visit, pairing] = [useKept(account, wanted).value, useKept(firstVisit, wanted).value, useKept(ownWorkspace, wanted).value];
  return workspaceStep(useWorkspace(), { me, visit, pairing, options: useServerOptions(wanted ? undefined : null) });
}

/** For the page's head: its mark then says that the workspace is being set up. */
export const useWorkspaceBeingMade = (): boolean => beingMade(useWorkspaceStep());
