// The tiles without a page of their own to show: one that is not there or whose files are broken, one that is not shared
// with the person any more, and the tile Memory, which the notes draw.

import { useState, type CSSProperties } from 'react';
import { LockIcon, SearchIcon, SpinnerIcon } from '../../parts/icons.tsx';
import { t } from '../../i18n/index.ts';
import { saidText } from '../../i18n/said.ts';
import { useHeld } from '../../parts/held.ts';
import { KnowsWindow } from '../../parts/knows-window.ts';
import { hasAssistantHere } from '../../rules/assistants.ts';
import { canReach } from '../../rules/workspace.ts';
import type { BoardResponse } from '../../server/index.ts';
import { hasPinnedWidget } from '../../shared/index.ts';
import { wall } from '../../parts/wall.ts';
import { around, useAround } from '../around.ts';
import { endedSentence, endedText, endedTitle, shownTitle } from '../names.ts';
import { tasks } from '../tasks.ts';
import { changeTile } from './OwnMenu.tsx';
import { MemoryBody } from './places.ts';
import { withoutSizes, type Standing } from './standing.ts';
import { TileCard } from './TileCard.tsx';
import { TileError } from './TileError.tsx';
import { TileMenu } from './TileMenu.tsx';
import { problemsFor, tileWrong } from './wrong.ts';

interface Props {
  /** The tile as the board names it. */
  name: string;
  board: BoardResponse;
  at: Standing;
  /** Its colour, in a look that gives each tile one. */
  paint?: CSSProperties;
}

/** One of the person's own that the board has nothing of. It can be repaired and taken off all the same. */
export function MissingTile({ name, board, at, paint }: Props) {
  const started = useHeld(tasks);
  const problems = problemsFor(board.problems, name);
  // No folder of that name and nothing broken: a quiet empty place, not an alarm.
  const missing = problems.length === 0;
  return (
    <TileCard
      name={name}
      paint={paint}
      at={withoutSizes(at)}
      title={name}
      label={t('{name}: can’t be shown', { name })}
      state="error"
      data={{ 'data-missing': missing ? '' : undefined }}
      mark={tileWrong(board, name, started, false) || at.folderCover?.wrong === true}
      menu={<TileMenu title={name} onChange={missing ? undefined : changeTile(board, name)} places={at.places} />}
      fit="card"
    >
      <TileError
        heading={t('This tile can’t be shown')}
        icon={missing ? <SearchIcon size={15} /> : undefined}
        details={
          missing
            ? [{ text: t('There’s no tile called “{name}”.', { name }) }]
            : // The board's problems: the hub's sentences in the page's language by their codes.
              problems.map((p) => ({ text: saidText(p.message, p.messageSaid), file: p.file }))
        }
      />
    </TileCard>
  );
}

/**
 * A reference whose widget is not shared with the user: never shared, unshared, or gone. A tile the
 * board showed before is told by its last title and who shared it; one it never showed without its
 * reference, which is a name for machines.
 */
export function NotSharedTile({ name, board, at, paint }: Props) {
  const onHub = useAround((page) => page.onHub());
  const [busy, setBusy] = useState(false);
  const ended = board.ended?.[name];
  const title = ended ? endedTitle(ended) : t('Not shared with you');
  const removes = (board.view ?? 'draft') === 'draft' && hasPinnedWidget(board.board.pinned, name);
  const possible = onHub || canReach(board.workspace);
  return (
    <TileCard
      name={name}
      paint={paint}
      at={withoutSizes(at)}
      title={title}
      label={ended ? endedSentence(ended) : t('Not shared with you')}
      className="tile-unshared"
      state="not-shared"
      menu={<TileMenu title={title} places={at.places} />}
      fit="card"
    >
      <div className="tile-notice" role="status">
        <span className="tile-notice-icon">
          <LockIcon size={15} />
        </span>
        <p className="tile-notice-heading">{ended ? endedSentence(ended) : t('This tile isn’t shared with you')}</p>
        <p className="tile-notice-text">{ended ? endedText(ended) : t('There was a shared tile here. It may no longer be shared.')}</p>
        {removes && (
          <button
            type="button"
            className="button"
            disabled={busy || !possible}
            title={possible ? undefined : t('Your AI is offline. You can change your board when it’s back')}
            onClick={() => {
              setBusy(true);
              // The board says itself when it could not be written.
              void around().takeOff(name).catch(() => {}).finally(() => setBusy(false));
            }}
          >
            {busy && <SpinnerIcon size={13} />}
            {t('Take it off my board')}
          </button>
        )}
      </div>
    </TileCard>
  );
}

/**
 * What the assistant knows, for the person alone. So nothing is
 * offered here that would hand a tile on, put something into it or tell somebody else of it; and a
 * wall, which has taken it off its board already (board/Board.tsx), draws nothing of it either.
 */
export function MemoryTile({ name, board, at, paint }: Props) {
  const onHub = useAround((page) => page.onHub());
  const [knowsOpen, setKnowsOpen] = useState(false);
  if (wall) return null;
  const title = shownTitle(board.widgets[name]!.manifest);
  return (
    <TileCard
      name={name}
      paint={paint}
      at={at}
      title={title}
      data={{ 'data-kind': 'memory' }}
      mark={tileWrong(board, name, [], false) || at.folderCover?.wrong === true}
      menu={<TileMenu title={title} onKnows={hasAssistantHere(board, onHub) ? { label: t('What your assistant knows'), open: () => setKnowsOpen(true) } : undefined} places={at.places} />}
      fit="full"
      lineBody={<MemoryBody as="line" />}
      windows={knowsOpen && <KnowsWindow set={null} onClose={() => setKnowsOpen(false)} />}
    >
      <MemoryBody as={at.zone === 'full' ? 'opened' : 'rest'} onOpen={at.onOpen} />
    </TileCard>
  );
}
