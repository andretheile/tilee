// What was done to the notes last: how a page is changed so that it can be undone, and what is said of it.

import { useEffect } from 'react';
import { useAction } from '../parts/action.ts';
import { t } from '../i18n/index.ts';
import type { NoteChange, NotePage } from '../server/index.ts';
import { changeNotes, loadNotePage } from './hub.ts';
import type { SetKey } from './pages.ts';
import { useSurroundings, type Surroundings } from './surroundings.ts';
import { conversationOf, nameOfAssistant } from './words.ts';

/** What was done to the notes last, and how it is undone. */
export interface Done {
  /** `kept`: an answer that left the note as it is; `right`: the note is right whatever the tile says; `asked`: the assistant was asked to do it. */
  what: 'changed' | 'deleted' | 'kept' | 'right' | 'asked';
  undo: (() => Promise<void>) | null;
}

/**
 * Changes a page, or a note on it, and gives the way back: the page as it was right before. That is asked
 * for anew, because an assistant may have noted something on it since it was shown, which "Undo" would
 * take away without a word.
 */
export async function changePage(set: SetKey, change: Exclude<NoteChange, { do: 'clear' | 'keep' | 'no-offer' }>): Promise<{ after: NotePage; back: (() => Promise<NotePage>) | null }> {
  const { path } = change;
  const before = (await loadNotePage(set, path)).page;
  const after = await changeNotes(set, change);
  return { after, back: before && (() => changeNotes(set, { do: 'text', path, sha: after.page?.sha ?? null, text: before.text })) };
}

/** Asks the assistant that has these notes for something, in the person's words, and shows its chat. */
export const askAssistant = (around: Surroundings, set: SetKey, text: string): Promise<void> => around.askAssistant(set, nameOfAssistant(around, set), text);

const SAID: Record<Done['what'], () => string> = {
  changed: () => t('That is what its notes say now.'),
  deleted: () => t('It no longer finds this in its notes.'),
  kept: () => t('It stays. You won’t be asked about it again.'),
  right: () => t('The note stays as it is.'),
  asked: () => t('Your assistant is working on it. You can see in the chat what it does.'),
};

/** After a change to the notes of `set`: what it means for the conversation that goes on, a new one, and the way back. */
export function DoneNotice({ done, set, onDone }: { done: Done; set: SetKey; onDone: () => void }) {
  const around = useSurroundings();
  const { busy, error, run, clear } = useAction();
  useEffect(() => clear(), [done, clear]);
  // Only what is another one now, or gone, is what a conversation may still go by.
  const remembers = done.what === 'changed' || done.what === 'deleted' ? conversationOf(around, set) : null;
  const act = (work: () => Promise<void>) =>
    void run(async () => {
      await work();
      onDone();
    });
  return (
    <div className="dialog-notice dialog-notice-action knows-done" role="status" data-testid="knows-done">
      <p>
        {SAID[done.what]()} {remembers !== null && (done.what === 'deleted' ? t('This conversation may still remember it.') : t('This conversation may still remember what was there.'))}
      </p>
      <span className="knows-done-actions">
        {done.undo && (
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => act(done.undo!)}>
            {t('Undo')}
          </button>
        )}
        {remembers !== null && (
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => act(() => around.newConversation(remembers))}>
            {t('New conversation')}
          </button>
        )}
      </span>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
