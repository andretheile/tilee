// What is in a tile, wherever it is drawn: its page in its frame, the site or the player in its place, its data and marks and
// their way to the hub, what others changed in it, what was in it before, what the assistant or its own reader would put into
// it, and its name. `card/` is the tile as it stands on the page, with its bar and its menu. Every area may know it; it knows
// none of them: what it needs of the page is given to it (standOn), and what they put at a tile has its places (card/places.ts).

export { ContentsChanged } from './ChatContents.tsx';
export { EmbedBody, EmbedNote } from './Embed.tsx';
export { FileReadingWindow } from './FileReading.tsx';
export { MarkNotice } from './MarkNotice.tsx';
export { PreviewFrame } from './Preview.tsx';
export { ProposedAnswers, ProposedChanges, proposedLine, ProposedLook, ProposedThings } from './Proposed.tsx';
export { RestoreNotice } from './RestoreNotice.tsx';
export { SiteBody, SiteOpenLink, siteProblems } from './Site.tsx';
export { useTileFiles } from './TileFiles.tsx';
export { FolderNewsLine, newsSwitch, TileNewsLine } from './TileNews.tsx';
export { WidgetFrame } from './WidgetFrame.tsx';
export { WidgetHistoryDialog } from './WidgetHistory.tsx';
export { chatAbout } from './card/OwnMenu.tsx';
export { SharedTile, type TileOfAnother } from './card/SharedTile.tsx';
export { Tile } from './card/Tile.tsx';
export { LineWords } from './card/TileCard.tsx';
export { TileLine } from './card/TileLine.tsx';
export { TileMenu } from './card/TileMenu.tsx';
export { lastEmpty, useQuiet } from './card/collapse.ts';
export { MemoryBody, PeopleStep, TileGraph, tileOffers, tileQuestions } from './card/places.ts';
export { tileWrong } from './card/wrong.ts';
export { standOn } from './around.ts';
export { type DataEntry, type DataSource } from './data-source.ts';
export { changesSent, changesWait, ensureData, putData, subscribeData, waitingTiles, whenWorkspaceBack } from './data.ts';
export { bodyRoom, movedByItself, useFit } from './fit.ts';
export { type FrameExtent } from './frame-talk.ts';
export { useLooked } from './looked.ts';
export { assistantName, boardTitle, endedSentence, endedText, endedTitle, joinAnd, nameWithout, sharedTitle, shownConnect, shownStep, shownTitle, tileNameOutside } from './names.ts';
export { tellsNews, visitBegins } from './news.ts';
export { peopleAgain } from './people.ts';
export { askedAgain, closeProposed, loadProposals, proposals } from './proposals.ts';
export { tileSource } from './source.ts';
export { putAway, refreshRefused, refreshTile, restoreBoard, restoreTile, type Task, tasks } from './tasks.ts';
export { noteTrouble, reportError, type TileTrouble, troubles } from './trouble.ts';
