import { useMemo } from 'react';
import type { BoardResponse } from '../../server/index.ts';
import { hasOwnPage, parseWidgetRef, tileTokens, tokensForAnotherAccount, type ThemeTokens } from '../../shared/index.ts';
import { shownTitle } from '../names.ts';
import { tileSource } from '../source.ts';
import { WidgetFrame } from '../WidgetFrame.tsx';

/**
 * One line of a folder's cover that the page makes: the tile's own frame in its cover view, as low as
 * a line, to look at only. The line takes no pointer and no keyboard (`inert`), and the frame may not
 * write; a press on the line is the folder's. A tile that is no page of its own (an embed, a site,
 * one not shared with the person) shows nothing there, only its title above. `folder`: the entry whose colour it has.
 */
export function TileLine({ name, board, tokens, folder }: { name: string; board: BoardResponse; tokens: ThemeTokens; folder: string }) {
  const info = board.widgets[name];
  const ref = parseWidgetRef(name);
  // It stands on the folder's colour. Another account's is told no more of the look than on the board, and lets that colour through.
  const isAnothers = ref !== null;
  const shown = useMemo(() => (isAnothers ? { ...tokensForAnotherAccount(tokens, folder), tileOpacity: 0 } : tileTokens(tokens, folder)), [tokens, folder, isAnothers]);
  if (!info || !hasOwnPage(info.manifest) || (ref && !info.shared)) return null;
  return (
    <div className="folder-line-frame" inert>
      <WidgetFrame
        key={`${name}:${board.view ?? 'draft'}:${info.revision}`}
        name={ref ? ref.name : name}
        dataKey={name}
        url={info.url}
        view="cover"
        title={shownTitle(info.manifest)}
        tokens={shown}
        source={tileSource}
        write={null}
        viewer={board.mode === 'server' ? board.user : null}
        writesNeedGesture={false}
        onFault={() => {}}
        onRuntimeError={() => {}}
      />
    </div>
  );
}
