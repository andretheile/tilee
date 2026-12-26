// The settings' Look: the board's own look, and below it what belongs to this browser and works while the board cannot be
// changed, how much it draws and the wall mode.

import { useShownState } from '../board-client.ts';
import { board as ownBoard, WallChoice } from '../board/index.ts';
import { settingsSections } from '../components/settings-entries.ts';
import { navigate } from '../hooks.ts';
import { DrawingChoice, LookSettings } from '../look/index.ts';
import { toChat } from '../parts/to-chat.ts';
import { canReach } from '../rules/workspace.ts';
import { boardTitle } from '../tile/index.ts';

/** The builder's chat on the board, with the beginning of the request in its field. */
function askBuilder(text: string): void {
  toChat.tellBuilder(text);
  navigate('/');
}

settingsSections.add({
  entry: 'look',
  Content: () => {
    // As the hub has it: a look that the person only tries is no choice of theirs yet.
    const board = ownBoard.use();
    const { workspaceMode, noBuilder } = useShownState();
    return (
      <div className="settings-body">
        {board && <LookSettings board={board} boardName={boardTitle(board.board.title)} online={canReach(board.workspace) || workspaceMode === 'hub'} onBuilder={noBuilder ? undefined : askBuilder} />}
        <DrawingChoice />
        <WallChoice />
      </div>
    );
  },
});
