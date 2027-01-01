// Taking an entry of the library or a starter of the gallery, from a card of the gallery or an offer card in the chat,
// always after a click. Every take names the version the person saw. What another person made is taken only from the step
// (TakeDialog.tsx), and only that step says that its script was seen, with the project, the instructions and the files
// it showed. When the entry changed meanwhile (409 `changed`), the page shows it again, the step too, and never takes it
// by itself.

import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/index.ts';
import { isWaking } from '../rules/workspace.ts';
import { HubError, type LibraryEntry, type LibraryEntryFull, type TakeRequest } from '../server/index.ts';
import { useWorkspace } from '../workspace/index.ts';
import { libraryEntry } from './library.ts';
import { askWhatItGets, needsScriptStep, needsTakeStep } from './needs.ts';
import { outcomeText, takeErrorText } from './take-words.ts';
import { TakeDialog } from './TakeDialog.tsx';
import { takeEntry, useTaking } from './taking.ts';

/** What a take is for: put it on the board as it is, or start from it with the builder. */
export type TakeAction = 'add' | 'start';

type TakeState =
  | { phase: 'idle' }
  | { phase: 'loading'; action: TakeAction }
  /** The step, open. `gets`: the secrets its script asks for that are set; null when that is not known. `changed`: it is another one than the person looked at. */
  | { phase: 'step'; action: TakeAction; entry: LibraryEntryFull; gets: string[] | null; changed: boolean }
  /** The take waits; `installing` while the packages of its project are being installed first. */
  | { phase: 'taking'; action: TakeAction; installing: boolean }
  | { phase: 'done'; action: TakeAction; widget: string }
  | { phase: 'failed'; action: TakeAction; error: string };

/** The name of a take's button, for each action. `again`: one taken from it is on the board already. */
export function takeLabel(action: TakeAction, where: Options['where'], again = false): string {
  if (action === 'start') return t('Start from this');
  if (again) return t('Add another');
  return where === 'gallery' ? t('Add to my board') : t('Take it as it is');
}

/** That a take waits for the packages of its project (`Take.installing`). */
export const Installing = () => (
  <p className="field-hint" role="status" data-testid="take-installing">
    {t('Installing the packages of its project. This can take some minutes; the tile follows.')}
  </p>
);

/** What the person says yes to in the step: the version, the project and the files that it showed, and its script. */
const seen = (entry: LibraryEntryFull): TakeRequest => ({
  version: entry.version,
  ...(needsScriptStep(entry) ? { script: 'seen' } : {}),
  ...(entry.project ? { project: entry.project.digest } : {}),
  hash: entry.hash,
});

/** The entry a 409 `changed` brings, when it is one. */
function changedEntry(error: HubError, id: string): LibraryEntryFull | null {
  const entry = error.details.entry as Partial<LibraryEntryFull> | undefined;
  return entry && entry.id === id && typeof entry.version === 'number' && Array.isArray(entry.files) ? (entry as LibraryEntryFull) : null;
}

/** The button that opened the step gets the focus back when the step closes. */
function useFocusBack(open: boolean): () => void {
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open || !opener.current) return;
    const button = opener.current;
    opener.current = null;
    if (button.isConnected && (document.activeElement === document.body || document.activeElement === null)) button.focus();
  }, [open]);
  return () => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };
}

interface Options {
  entry: LibraryEntry;
  /** Where the buttons are: the gallery's cards, or the offer cards under a builder's answer. */
  where: 'gallery' | 'chat';
  /** The entry with its files, when the caller has it already in the version shown (it loads it otherwise). */
  full: LibraryEntryFull | null;
  /** After a take that worked: what to do next, with the name the copy got. */
  onTaken: (action: TakeAction, widget: string) => void;
  /** The entry is gone (404), or it changed (409): the caller loads it again. */
  onGone: () => void;
}

export interface Take {
  state: TakeState;
  /** The action whose button works now; null while none does. */
  busy: TakeAction | null;
  /** Takes it, after the step when the entry needs one. */
  start: (action: TakeAction) => void;
  /** The step, while it is open. */
  dialog: React.ReactNode;
  /** Any take of this page is on its way. */
  waiting: boolean;
  /** This one waits for the workspace's wake, which its button says. */
  wakes: boolean;
  installing: boolean;
}

export function useTake({ entry, where, full, onTaken, onGone }: Options): Take {
  const workspace = useWorkspace();
  const waiting = useTaking();
  const [state, setState] = useState<TakeState>({ phase: 'idle' });
  const openedHere = useFocusBack(state.phase === 'step');
  const there = useRef(true);
  useEffect(() => {
    there.current = true;
    return () => {
      there.current = false;
    };
  }, []);
  const set = (next: TakeState) => {
    if (there.current) setState(next);
  };

  const step = async (action: TakeAction, shown: LibraryEntryFull, changed: boolean) =>
    set({ phase: 'step', action, entry: shown, gets: await askWhatItGets(shown.wantsSecrets), changed });

  const failed = (action: TakeAction, error: unknown) => {
    if (error instanceof HubError && (error.code === 'unknown_entry' || error.code === 'changed')) onGone();
    set({ phase: 'failed', action, error: takeErrorText(error) });
  };

  const take = async (action: TakeAction, body: TakeRequest) => {
    set({ phase: 'taking', action, installing: false });
    try {
      const outcome = await takeEntry(entry.id, { ...body, place: true }, () => set({ phase: 'taking', action, installing: true }));
      if (!outcome.ok || !outcome.widget) return set({ phase: 'failed', action, error: outcomeText(outcome) });
      set({ phase: 'done', action, widget: outcome.widget });
      onTaken(action, outcome.widget);
    } catch (error) {
      if (error instanceof HubError && error.code === 'changed') {
        // Nothing was taken. The entry as it is now is shown again, never taken by itself.
        const now = changedEntry(error, entry.id) ?? (await libraryEntry(entry.id).catch(() => null));
        if (now && needsTakeStep(now)) {
          onGone();
          return step(action, now, true);
        }
      }
      failed(action, error);
    }
  };

  const start = (action: TakeAction) => {
    if (state.phase === 'loading' || state.phase === 'taking' || waiting) return;
    if (!needsTakeStep(entry)) return void take(action, { version: full?.version ?? entry.version });
    openedHere();
    set({ phase: 'loading', action });
    const loading = full && full.version === entry.version ? Promise.resolve(full) : libraryEntry(entry.id);
    void loading.then((files) => step(action, files, false)).catch((error: unknown) => failed(action, error));
  };

  const dialog = state.phase === 'step' && (
    <TakeDialog
      // A new version is a new step: nothing of the one before carries over.
      key={state.entry.version}
      entry={state.entry}
      gets={state.gets}
      changed={state.changed}
      waiting={waiting}
      label={takeLabel(state.action, where)}
      onCancel={() => set({ phase: 'idle' })}
      onTake={(playbook) => void take(state.action, { ...seen(state.entry), ...(playbook ? { playbook } : {}) })}
    />
  );
  return {
    state,
    busy: state.phase === 'loading' || state.phase === 'taking' ? state.action : null,
    start,
    dialog,
    waiting,
    wakes: state.phase === 'taking' && isWaking(workspace),
    installing: state.phase === 'taking' && state.installing,
  };
}
