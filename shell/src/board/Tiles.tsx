// The tiles and folders of the board with Today over or among them, or the tiles of the folder that is open.

import { showFirstSteps, type FirstStepsCard } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { isFolder, type PinnedEntry } from '../shared/index.ts';
import { wall } from '../parts/wall.ts';
import { saveLayout } from './arrangement.ts';
import type { Drawn } from './drawn.ts';
import { EmptyBoard, EmptyWall } from './EmptyBoard.tsx';
import { withCollapsed, withFolderTiles } from './folders.ts';
import { Grid } from './Grid.tsx';
import type { DayHere } from './use-day-here.tsx';
import { isEmpty } from './use-first-steps-here.ts';
import type { Here } from './use-here.ts';

interface TilesProps {
  here: Here;
  day: DayHere;
  drawn: Drawn;
  /** Which of an entry's tiles are new on the board. */
  newOf: (entry: PinnedEntry) => string | undefined;
  firstSteps: FirstStepsCard;
}

export function Tiles({ here, day, drawn, newOf, firstSteps }: TilesProps) {
  const { board, own, online, listed, inColumn, sheet, folder, name, placing, arrangement } = here;
  const { layout, on: arranging, ofPage, change } = arrangement;
  const grid = {
    drawn,
    arranging,
    newOf,
    inColumn,
    list: day.list,
    opened: sheet,
    placesOf: placing.ofTile,
    // Collapsing a tile to its bar, on the board and in a folder: the person's choice, kept with the board where its
    // arrangement can be saved. Null takes the choice away: the tile follows its page again.
    collapse: own && !ofPage && !listed ? { online, onChange: (tile: string, collapsed: boolean | null) => void saveLayout(withCollapsed(board.board.pinned, tile, collapsed)) } : null,
  };
  if (folder) {
    const { folder: key, subTiles } = folder;
    return <Grid key={`folder:${key}`} {...grid} entries={subTiles} label={name ?? ''} folder={key} removes={false} onArrange={(next, said) => change(withFolderTiles(layout, key, next), said)} />;
  }
  const into = (index: number, key: string) => {
    const entry = layout[index];
    if (entry && isFolder(entry)) arrangement.say(t('You can’t put a folder inside another folder.'));
    else if (entry) placing.putInto(entry.widget, key);
  };
  return (
    <>
      {day.over}
      {(layout.length > 0 || arranging) && (
        <Grid
          {...grid}
          entries={layout}
          label={t('Pinned')}
          folder={null}
          removes={ofPage}
          dayKeys={day.keys}
          day={day.inGrid}
          due={day.due}
          onArrange={change}
          folderMenu={placing.folderMenu}
          onInto={into}
        />
      )}
      {isEmpty(here.board) && <Nothing here={here} firstSteps={firstSteps} />}
    </>
  );
}

/**
 * On an empty board the First steps card stands in place of the text; once its first step was skipped, the text stays below
 * it, for the way back to that step.
 */
function Nothing({ here, firstSteps }: Pick<TilesProps, 'here' | 'firstSteps'>) {
  const { server, onHub, noBuilder, acting, published, arrangement } = here;
  if (wall) return <EmptyWall />;
  if (arrangement.on || (firstSteps.shown && (!firstSteps.skipped || firstSteps.focus?.part === 'tiles'))) return null;
  return (
    <EmptyBoard
      server={server}
      noWorkspace={onHub}
      noBuilder={noBuilder}
      withCard={firstSteps.shown}
      onConnectAi={() => showFirstSteps('ai')}
      onSuggest={!acting && !published ? () => showFirstSteps('tiles') : undefined}
    />
  );
}
