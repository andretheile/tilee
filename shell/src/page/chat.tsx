// Puts the chat where the page shows it, with what the tiles have under its answers. It tells the chat what other areas know,
// does for it what is theirs, and does for them what they ask of the chat (parts/to-chat.ts).

import { shownBoard } from '../board/index.ts';
import * as chat from '../chat/index.ts';
import { underAnswer } from '../chat/index.ts';
import { offeredEntries, useHereWith } from '../settings/index.ts';
import { goToFirstSteps } from '../entry/index.ts';
import { openSettings } from '../parts/settings-window.ts';
import { toChat } from '../parts/to-chat.ts';
import { canReach } from '../rules/workspace.ts';
import { entryName, settingsOfPath } from '../settings-place.ts';
import { ContentsChanged, ProposedChanges } from '../tile/index.ts';
import { useWorkspace } from '../workspace/index.ts';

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

// --- what the tiles have under its answers ---

underAnswer.add({
  at: 'contents',
  OfAnswer: ({ message: { run, contents } }) => {
    const online = canReach(useWorkspace());
    return run && contents?.length ? <ContentsChanged run={run} contents={contents} online={online} /> : null;
  },
});
underAnswer.add({
  at: 'proposed',
  OfAnswer: ({ message: { run, proposed } }) => (run && proposed?.length ? <ProposedChanges run={run} proposed={proposed} /> : null),
});
