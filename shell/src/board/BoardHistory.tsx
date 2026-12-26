// The history of the board, an entry of the settings, which names and explains it: every saved version, newest first, and
// "Restore", which makes a new version that brings an earlier state back. History itself is never lost, and what is in the
// tiles is not touched. Each version says which tiles it changed, and "Removed tiles" lists those that one took away, with
// "Bring back".

import { useState } from 'react';
import { useAction } from '../action.ts';
import { SpinnerIcon } from '../components/icons.tsx';
import { waitingWord } from '../components/Waking.tsx';
import { errorSentence } from '../error-sentence.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import { versionLines } from '../restored.ts';
import { canReach, isWaking } from '../rules/workspace.ts';
import { kept, useLoaded, type HistoryCommit, type HistoryResponse } from '../server/index.ts';
import type { BoardResponse } from '../shared/index.ts';
import { joinAnd, restoreBoard, RestoreNotice, shownTitle, tasks } from '../tile/index.ts';
import { RemovedTiles } from './RemovedTiles.tsx';
import { restoreFailure } from './restore-failure.ts';

const history = kept('GET /api/history');

/** What of the board says how its versions are shown. */
interface Around {
  board: BoardResponse | null;
  /** The board lives on the hub, which restores it without a workspace. */
  onHub: boolean;
  /** Who acts for the board's account, where it is one of a page. */
  actor: object | null;
}

export function BoardHistory({ board, onHub, actor }: Around) {
  const now = useNow();
  const { value: all, error } = useLoaded(history);
  const [asking, setAsking] = useState<string | null>(null);
  const action = useAction(restoreFailure);
  const restores = useHeld(tasks).filter((task) => task.type === 'restore');
  if (!all) return <Section><p className="panel-empty">{error ? errorSentence(error) : t('Loading the history…')}</p></Section>;

  // A restore wakes a sleeping workspace and waits for it, and says so.
  const workspace = board?.workspace ?? all.workspace;
  const online = canReach(workspace) || onHub;
  const waking = isWaking(workspace);
  // The board's own; a tile's carries its name.
  const restore = restores.find((task) => !task.widget);
  // The workspace takes one restore at a time, of the board or of a tile.
  const restoring = restores.some((task) => task.status === 'pending');
  /** A tile's title as the person knows it: from the board, else the title it last had, else its name. */
  const titleOf = (tile: string): string => shownTitle(own(board?.widgets, tile)?.manifest) ?? own(all.removedWidgets, tile)?.title ?? tile;
  const wordsOf = (version: HistoryCommit) => versionLines(version, all.commits, now, actor, { titleOf });

  return (
    <Section>
      {!online && (
        <p className="panel-notice" data-tone="muted" role="status">
          {workspace.lastSeen
            ? t('Your AI is offline (last seen {when}). You can restore once it is back.', { when: relativeTime(workspace.lastSeen, now) })
            : t('Your AI is offline. You can restore once it is back.')}
        </p>
      )}
      <RestoreNotice task={restore} commits={all.commits} />
      {action.error && (
        <p className="panel-notice" data-tone="danger" role="alert">
          {action.error}
        </p>
      )}
      <RemovedTiles history={all} online={online} waking={waking} restoring={restoring} wordsOf={(version) => wordsOf(version).subject} now={now} />
      {all.commits.length === 0 ? (
        <p className="panel-empty">{onHub ? t('No history yet. It starts with the next change of this board.') : t('No history yet. It appears once your AI has started.')}</p>
      ) : (
        <ol className="commits">
          {all.commits.map((version) => (
            <Version
              key={version.sha}
              version={version}
              state={stateOf(version, all, restore?.status === 'pending' ? restore.sha : undefined)}
              words={wordsOf(version)}
              changed={(version.widgets ?? []).map(titleOf)}
              now={now}
              online={online}
              restoring={restoring}
              asking={asking === version.sha}
              sending={action.busy === null ? null : action.busy === version.sha ? (waking ? 'waits' : 'goes') : 'another'}
              onAsk={(ask) => {
                if (ask) action.clear();
                setAsking(ask ? version.sha : null);
              }}
              onRestore={() => void action.run(() => restoreBoard(version.sha), version.sha).then((begun) => begun && setAsking(null))}
            />
          ))}
        </ol>
      )}
    </Section>
  );
}

const Section = ({ children }: { children: React.ReactNode }) => (
  <section className="settings-section board-history" aria-label={t('Board history')} data-testid="board-history">
    {children}
  </section>
);

/** A tile's name can be one that every object has. */
const own = <T,>(all: Record<string, T> | undefined, name: string): T | undefined => (all && Object.hasOwn(all, name) ? all[name] : undefined);

/** `now`: the board is as in this version. */
type VersionState = 'now' | 'restoring' | 'earlier';

const stateOf = ({ sha }: HistoryCommit, { head }: HistoryResponse, restoring: string | undefined): VersionState => (sha === head ? 'now' : sha === restoring ? 'restoring' : 'earlier');

interface VersionProps {
  version: HistoryCommit;
  state: VersionState;
  words: { subject: string; author: string };
  /** The titles of the tiles that it changed. */
  changed: readonly string[];
  now: number;
  online: boolean;
  /** A restore goes, of whatever. */
  restoring: boolean;
  /** The question before a restore stands open, here. */
  asking: boolean;
  /** The restore of this version is being sent, or waits for the workspace's wake; or `another` one's is. */
  sending: 'goes' | 'waits' | 'another' | null;
  onAsk: (ask: boolean) => void;
  onRestore: () => void;
}

function Version({ version, state, words, changed, now, online, restoring, asking, sending, onAsk, onRestore }: VersionProps) {
  return (
    <li className="commit" data-current={state === 'now' || undefined} data-sha={version.sha}>
      <span className="commit-rail" aria-hidden="true" />
      <div className="commit-body">
        <p className="commit-message">{words.subject || t('(no message)')}</p>
        <p className="commit-meta">
          {/* The version's short hash, for whoever needs it, in the time's own details. */}
          <time dateTime={version.at} title={t('{time}, version {sha}', { time: fullTime(version.at), sha: version.sha.slice(0, 7) })}>
            {relativeTime(version.at, now)}
          </time>
          {words.author && <span>{words.author}</span>}
        </p>
        <Changed titles={changed} />
        {asking && state !== 'restoring' && (
          <div className="commit-confirm" role="group" aria-label={t('Confirm restore')}>
            <p>{t('Restore the board to this version? The current version stays in the history.')}</p>
            <div className="commit-confirm-actions">
              <button type="button" className="button button-primary" disabled={sending !== null || !online} data-waiting={sending === 'waits' ? '' : undefined} onClick={onRestore}>
                {(sending === 'goes' || sending === 'waits') && <SpinnerIcon size={13} />}
                {sending === 'waits' ? waitingWord() : t('Restore this version')}
              </button>
              <button type="button" className="button" onClick={() => onAsk(false)}>
                {t('Cancel')}
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="commit-side">
        {state === 'now' && <span className="badge">{t('Current#version')}</span>}
        {state === 'restoring' && (
          <span className="commit-pending" role="status">
            <SpinnerIcon size={13} />
            {t('Restoring…')}
          </span>
        )}
        {state === 'earlier' && !asking && (
          <button type="button" className="button button-small" disabled={!online || restoring} title={online ? undefined : t('Your AI is offline')} onClick={() => onAsk(true)}>
            {t('Restore')}
          </button>
        )}
      </div>
    </li>
  );
}

/** At most this many names in a version's line; the rest are counted. */
const CHANGED_SHOWN = 4;

function Changed({ titles }: { titles: readonly string[] }) {
  if (titles.length === 0) return null;
  const list = titles.slice(0, CHANGED_SHOWN).join(', ');
  const more = titles.length - CHANGED_SHOWN;
  return (
    <p className="commit-widgets" data-testid="commit-widgets" title={joinAnd(titles)}>
      {more > 0 ? t('Changed: {list} and {n} more|Changed: {list} and {n} more', { list, n: more }) : t('Changed: {list}', { list })}
    </p>
  );
}
