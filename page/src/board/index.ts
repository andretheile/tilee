// The board of the person: loaded and kept current, arranged, and shown.

export { putOnBoard, saveLayout, savePageLayout, takeOffBoard } from './arrangement.ts';
export { Board } from './Board.tsx';
export { BoardHistory } from './BoardHistory.tsx';
export { newFolderOf } from './folders.ts';
export { beginVisit, board, boardFailure, boardView, leaveBoard, loadBoard, showBoard, useWithEachBoard, whenBoardCame, type Came } from './loaded.ts';
export { aboutSharing, ShareFolder, ShareLikeFolder } from './neighbours.ts';
export { showTile } from './new-tiles.ts';
export { SaidOverBoard } from './OverBoard.tsx';
export { PlaceButton, type PlaceButtonProps } from './PlaceButton.tsx';
export { shownBoard } from './shown.ts';
export { TileSheet, useHeldSheet } from './TileSheet.tsx';
export { useTitleOf } from './titles.ts';
export { inBar, TopBar, type BarPlace } from './TopBar.tsx';
export { ToTop } from './ToTop.tsx';
export { countVisits } from './visits.ts';
export { WallChoice } from './WallChoice.tsx';
