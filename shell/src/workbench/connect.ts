// A tile's connect script, which connects it to a service: it runs for the person alone in their workspace, gives a link to
// open and at times asks for what the service showed. One runs at a time, and its dialog shows over whatever page is open.

import { useSyncExternalStore } from 'react';
import { errorSentence, notWoken, notWokenSentence, offlineSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import type { Told } from '../i18n/said.ts';
import { encryptLoginCode, EncryptionError } from '../login-crypto.ts';
import { UnreachableError } from '../reach.ts';
import { HubError } from '../request.ts';
import { ask, hear, whenMissed, whenSignedOut, type ConnectTold, type PublicKey, type TriggerOutcome } from '../server/index.ts';
import type { Said } from '../shared/index.ts';

/** A script as its dialog shows it. */
export interface Connecting {
  /** Null until the hub has answered the start. */
  id: string | null;
  tile: string;
  phase: 'starting' | 'waiting' | 'link' | 'need-code' | 'sending-code' | 'checking' | 'done' | 'error';
  url: string | null;
  /** What the script said about the link, as it said it. */
  note: string | null;
  /** What the script asks the person to paste. */
  label: string | null;
  /** The runner's one-time key, while the script waits for what is pasted. */
  publicKey: PublicKey | null;
  /** Why what was pasted last did not work; read in the page's language when shown. */
  codeError: Told | null;
  ok: boolean | null;
  message: string;
  /** The code of `message`. */
  messageSaid?: Said | null;
}

type Step = ConnectTold extends infer Any ? (Any extends ConnectTold ? Omit<Any, 'connect' | 'widget'> : never) : never;

let shown: Connecting | null = null;
const hearers = new Set<() => void>();
const show = (next: Connecting | null) => {
  shown = next;
  for (const hearer of [...hearers]) hearer();
};
const subscribe = (hearer: () => void) => {
  hearers.add(hearer);
  return () => void hearers.delete(hearer);
};

/** The script whose dialog shows now, if any. */
export const useConnecting = (): Connecting | null => useSyncExternalStore(subscribe, () => shown);

const ended = ({ phase }: Connecting) => phase === 'done' || phase === 'error';

const starting = (tile: string): Connecting => ({ id: null, tile, phase: 'starting', url: null, note: null, label: null, publicKey: null, codeError: null, ok: null, message: '' });

function after(now: Connecting, step: Step): Connecting {
  switch (step.step) {
    case 'link':
      return { ...now, phase: now.phase === 'need-code' ? 'need-code' : 'link', url: step.url, note: step.note };
    case 'need-code': {
      // It asks again for what it was just given.
      const codeError: Told | null = now.phase === 'checking' ? () => t('That did not work. Copy it again from the site and paste it here.') : now.codeError;
      return { ...now, phase: 'need-code', publicKey: step.publicKey, label: step.label, codeError };
    }
    case 'done':
      return { ...now, phase: 'done', ok: step.ok, message: step.message, messageSaid: step.messageSaid ?? null, publicKey: null };
  }
}

/** The steps of a script that came before the answer to its start did, by its id. */
const early = new Map<string, ConnectTold[]>();
/** The dialog was closed before that answer: the script ends as soon as its id is known. */
let givenUp = false;
/** Somebody is there whose script may be under way. */
let looked = false;

function told(news: ConnectTold): void {
  if (!shown) return;
  if (shown.id === null) {
    if (shown.tile === news.widget) early.set(news.connect, [...(early.get(news.connect) ?? []), news]);
    return;
  }
  if (shown.id === news.connect && !ended(shown)) show(after(shown, news));
}

hear<ConnectTold>('connect', told);

// The answer to what was pasted: the runner could not use it, and the script then asks again with a fresh key or ends; or
// the script has it.
hear<TriggerOutcome>('trigger', (outcome) => {
  if (outcome.type !== 'connect-code' || !shown || shown.id !== outcome.connect) return;
  const checking = shown.phase === 'sending-code' || shown.phase === 'checking';
  if (!outcome.ok) {
    const codeError: Told = outcome.message ? { text: outcome.message, said: outcome.messageSaid } : () => t('What you pasted could not be used.');
    show({ ...shown, phase: checking ? 'waiting' : shown.phase, codeError });
  } else if (shown.phase === 'sending-code') show({ ...shown, phase: 'checking', codeError: null });
});

// Every page asks after a gap, in a moment of its own (server/kept.ts, `onEveryPage`).
whenMissed(() => {
  if (looked) window.setTimeout(lookForConnect, Math.random() * 2000);
});
whenSignedOut(() => {
  looked = false;
  show(null);
});

/** Shows the script that is under way, as after a reload of the page, and what the page did not hear of the one it shows. */
export async function lookForConnect(): Promise<void> {
  looked = true;
  const { connect: going, ended: end } = await ask('GET /api/connects').catch(() => ({ connect: null, ended: undefined }));
  if (going && !shown) {
    const now: Connecting = { ...starting(going.widget), id: going.id, phase: 'waiting' };
    return show(going.step ? after(now, going.step) : now);
  }
  if (!shown?.id) return;
  const step = going?.id === shown.id ? going.step : null;
  const news = step?.step === 'need-code' ? JSON.stringify(shown.publicKey) !== JSON.stringify(step.publicKey) : step?.step === 'link' && shown.url !== step.url;
  if (going && step && news) told({ connect: going.id, widget: going.widget, ...step });
  if (end) told(end);
}

const cancel = (id: string) => void ask('POST /api/connects/{id}/cancel', { id }).catch(() => {});

/** Starts a tile's connect script; its dialog follows. */
export async function startConnect(tile: string): Promise<void> {
  givenUp = false;
  early.clear();
  const begun = starting(tile);
  show(begun);
  try {
    const { connect: id } = await ask('POST /api/widgets/{tile}/connect', { tile });
    if (givenUp || shown !== begun) return cancel(id);
    const steps = early.get(id) ?? [];
    early.clear();
    show(steps.reduce(after, { ...begun, id, phase: 'waiting' }));
  } catch (error) {
    if (shown !== begun) return;
    if (error instanceof HubError && error.code === 'connect_in_progress') {
      // Another tab or an earlier visit started one: that one shows.
      show(null);
      await lookForConnect();
      if (shown) return;
    }
    show({ ...begun, phase: 'error', ok: false, message: connectErrorText(error) });
  }
}

/** Sends what the person pasted, sealed for the runner's one-time key (as a sign-in code is). */
export async function sendPasted(text: string): Promise<void> {
  if (!shown?.id || !shown.publicKey || shown.phase !== 'need-code') return;
  const { id, publicKey } = shown;
  show({ ...shown, phase: 'sending-code', codeError: null });
  try {
    await ask('POST /api/connects/{id}/code', { id, body: await encryptLoginCode(text, id, publicKey) });
  } catch (error) {
    const now = shown as Connecting | null;
    if (now?.id === id && now.phase === 'sending-code') show({ ...now, phase: 'need-code', codeError: () => connectErrorText(error) });
  }
}

/** Cancels the script that is under way, or closes the dialog of one that ended. */
export function closeConnect(): void {
  const now = shown;
  show(null);
  if (!now || ended(now)) return;
  if (now.id) cancel(now.id);
  else givenUp = true;
}

/** Why a script did not start, or did not take a step. */
function connectErrorText(error: unknown): string {
  if (error instanceof UnreachableError || error instanceof EncryptionError) return error.message;
  if (notWoken(error)) return notWokenSentence();
  if (!(error instanceof HubError)) return t("Can't reach the server. Check your connection.");
  switch (error.code) {
    case 'workspace_offline':
      return offlineSentence(error);
    case 'workspace_not_protected':
      return t('This server needs an update before a tile can connect a service. Ask your administrator.');
    case 'too_many_connects':
      return t('Too many connections were started. Wait 10 minutes, then try again.');
    case 'no_connect_script':
      return t('This tile has no connect script now. Ask the builder to add one.');
    case 'not_waiting_for_code':
      return t('The connection is not waiting for anything to be pasted right now.');
    case 'code_too_large':
      return t('That is too long. Paste only what the site showed.');
    case 'unknown_connect':
    case 'connect_ended':
      return t('This connection has ended. Start it again.');
    default:
      return errorSentence(error);
  }
}
