// Sharing: whom the person lets see their tiles, by name, by list, by a link, on their page or on other servers; what others
// share with them; and the questions and wishes about a tile that they share. The page puts it where it shows (page/sharing.tsx).

export { AskAnswers, askedNote } from './AskAnswers.tsx';
export { outcomeText } from './ask-words.ts';
export { audienceSentence } from './who-sees.tsx';
export { answerAsk, asks, dropPrepared, movesWithAsks } from './asks.ts';
export { sharedUnlikeFolder } from './like-folder.ts';
export { givenIn, otherServers } from './other-servers.ts';
export { useQuestions, useWhoSees } from './OnTile.tsx';
export { useWishesFor } from './TileWishes.tsx';
export { buildWish, canBuild, settleWish, wishes } from './wishes.ts';
export { PageSettingsPanel } from './PageSettings.tsx';
export { PeopleSettings } from './PeopleSettings.tsx';
export { PeopleStep } from './PeopleStep.tsx';
export { PersonField } from './PersonField.tsx';
export { PreparedAskCards } from './PreparedAsk.tsx';
export { askShare, ShareDialogs } from './ShareDialogs.tsx';
export { SharedTiles, sharedSections } from './SharedTiles.tsx';
export { audienceIn, shared, shares } from './shares.ts';
export { SurroundingsProvider, type Surroundings } from './surroundings.ts';
export { AsksDialog, FolderShareDialog, Lists, loadSharing, PreparedAskWindow, SharedFolderDialog, ShareLikeFolderDialog, StopAsksDialog, withWindows } from './windows.ts';
