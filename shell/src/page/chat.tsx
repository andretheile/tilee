// Puts the chat where the page shows it. It tells the chat what other areas know, does for it what is theirs, and does for
// them what they ask of the chat (parts/to-chat.ts). What they have under its answers is in answers.tsx.

import { shownBoard } from '../board/index.ts';
import * as chat from '../chat/index.ts';
import { offeredEntries, useHereWith } from '../settings/index.ts';
import { goToFirstSteps } from '../entry/index.ts';
import { openSettings } from '../parts/settings-window.ts';
import { toChat } from '../parts/to-chat.ts';
import { entryName, settingsOfPath } from '../words/settings-place.ts';

// --- what the chat has of the areas beside it ---

const tellBoard = () => chat.shownBoard.set(shownBoard.get());
shownBoard.subscribe(tellBoard);
tellBoard();

chat.page.fill({
  useSettingsPage: () => {
    const here = useHereWith(shownBoard.use());
    return (name) => {
      const entry = settingsOfPath(`/settings/${name}`)?.entry;
      return entry && offeredEntries(here, entry).includes(entry) ? { entry, title: entryName(entry, here), open: () => openSettings(entry) } : null;
    };
  },
});

// --- what other areas ask of it ---

toChat.fill({
  useDock: chat.useBoardChat,
  usePageDock: (options) =>
    chat.useChatDock({
      ...options,
      onAgents: () => openSettings('agents'),
      onInternet: () => openSettings('agent'),
      onFirstSteps: () => goToFirstSteps('ai'),
    }),
  waits: () => chat.putInto.get() !== null,
  useHasWritten: chat.useHasWritten,
  choose: chat.choose,
  open: chat.openOn,
  showAnswerOf: chat.openOnAnswerOf,
  canBeAbout: (key) => chat.canChatAbout(key),
  about: chat.chatAbout,
  takeFiles: chat.takeFiles,
  askBuilder: chat.askBuilder,
  tellBuilder: chat.tellBuilder,
  askAssistant: chat.askAssistant,
  send: chat.sendAside,
});

chat.withConversation.add(() => import('./answers.tsx'));
