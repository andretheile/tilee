// Under an answer whose run changed what is in tiles: a line per tile that says what changed, and
// "Undo". The hub undoes only that change, and only while nothing else changed the tile since; then the
// line says so and opens the tile's history, for a tile of the person's own. A press never moves
// anything: the line stays where it is.

import { useState } from 'react';
import { parseWidgetRef } from '../shared/index.ts';
import { HistoryIcon, SpinnerIcon } from '../components/icons.tsx';
import { errorSentence } from '../error-sentence.ts';
import type { RunContents } from '../server/index.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { ask } from '../server/index.ts';
import { useAround, useTitleOf } from './around.ts';
import { changeWords } from './contents-words.ts';
import { WidgetHistoryDialog } from './WidgetHistory.tsx';

interface Props {
  run: string;
  contents: readonly RunContents[];
  /** Whether what restores a tile's version, its workspace or the hub, is there now. */
  online: boolean;
}

export function ContentsChanged({ run, contents, online }: Props) {
  const [history, setHistory] = useState<string | null>(null);
  const board = useAround((page) => page.board());
  const titleOf = useTitleOf();
  return (
    <div className="chat-next" role="group" aria-label={t('Changed contents')} data-testid="contents-changed" data-run={run}>
      {contents.map((one) => (
        <ChangedTile key={one.tile} run={run} one={one} title={titleOf(one.tile)} onHistory={parseWidgetRef(one.tile) || !board?.widgets[one.tile] ? undefined : () => setHistory(one.tile)} />
      ))}
      {history && <WidgetHistoryDialog name={history} title={titleOf(history)} online={online} onClose={() => setHistory(null)} contents />}
    </div>
  );
}

/** How the undo of one tile went, as far as this page knows: `asks`: its earlier contents have another form. */
type Went = 'back' | 'gone' | 'changed' | 'asks';

/** Undoes what `run` changed in a tile, one of the person's or someone else's. */
function undoRun(tile: string, run: string, otherVersion: boolean): Promise<unknown> {
  const theirs = parseWidgetRef(tile);
  const body = { run, ...(otherVersion && { otherVersion }) };
  return theirs ? ask('POST /api/shared/{owner}/{tile}/contents/undo', { owner: theirs.owner, tile: theirs.name, body }) : ask('POST /api/widgets/{tile}/contents/undo', { tile, body });
}

function ChangedTile({ run, one, title, onHistory }: { run: string; one: RunContents; title: string; onHistory?: () => void }) {
  const [sending, setSending] = useState(false);
  const [went, setWent] = useState<Went | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stands = went ?? one.stands ?? null;
  // A change that could not be undone any more when the chat loaded is told as it was, without a word on that.
  const said =
    stands === 'back'
      ? t('Put back')
      : went === 'gone'
        ? t('What was there before is no longer kept.')
        : stands === 'changed'
          ? onHistory
            ? t('Changed again since then. Look in its history.')
            : t('Changed again since then, so it can no longer be undone here.')
          : stands === 'asks'
            ? t('What was there before has another form than the tile reads now. It may not show it correctly.')
            : null;

  const undo = async (otherVersion: boolean) => {
    setSending(true);
    setError(null);
    try {
      await undoRun(one.tile, run, otherVersion);
      setWent('back');
    } catch (failure) {
      const code = failure instanceof HubError ? failure.code : '';
      if (code === 'changed') setWent('changed');
      else if (code === 'not_kept' || code === 'unknown_widget') setWent('gone');
      else if (code === 'other_version') setWent('asks');
      else setError(errorSentence(failure));
    } finally {
      setSending(false);
    }
  };
  const undoButton = (label: string, otherVersion: boolean) => (
    <button type="button" className="chat-suggest" aria-label={t('{action}: {title}', { action: label, title })} disabled={sending} onClick={() => void undo(otherVersion)}>
      {sending && <SpinnerIcon size={13} />}
      {label}
    </button>
  );

  return (
    <div className="chat-next-hint" data-tile={one.tile} data-stands={stands ?? 'kept'}>
      <p className="chat-next-note">{t('{title}: {changes}', { title, changes: changeWords(one.changes) })}</p>
      {stands === null && undoButton(t('Undo'), false)}
      {said && (
        <p className="chat-next-note" role="status">
          {said}
        </p>
      )}
      {stands === 'changed' && onHistory && (
        <button type="button" className="chat-suggest" onClick={onHistory}>
          <HistoryIcon size={13} /> {t('History')}
        </button>
      )}
      {stands === 'asks' && undoButton(t('Put it back all the same'), true)}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
