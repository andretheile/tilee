// The chat with the person's AI: with the board's assistant, which talks about their data and never changes a tile, with
// the builder, which changes the board, and one for each tile or folder that has a chat of its own. It keeps what was said,
// sends what the person writes, also after the server was away, and draws the dock with its button and the panel.
//
// What it needs of the page, it is told (`shownBoard`) or asks for (`page`); what stands under an answer about another area
// comes from there (`underAnswer` and the places beside it). Areas that hand something to the chat do so by parts/to-chat.ts.

export { page, shownBoard } from './around.ts';
export { ChangedOffer, FoundTiles, MergedTile, PreparedCopy, underAnswer, withConversation, type OfAnswer, type OfRun } from './cards.ts';
export { useBoardChat, useChatDock } from './ChatDock.tsx';
export { beginAnew, useHasWritten } from './conversations.ts';
export { askAssistant, askBuilder, putInto, tellBuilder } from './input.ts';
export { openOn, openOnAnswerOf, openOnMessage } from './open.ts';
export { send, sendAside } from './sending.ts';
export { choose } from './shown.ts';
export { canChatAbout, chatAbout, openTileChat, takeFiles } from './tile-chats.ts';
