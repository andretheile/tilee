// Puts the chat where the page shows it, with what the tiles have under its answers. It tells the chat what other areas know,
// does for it what is theirs, and does for them what they ask of the chat (parts/to-chat.ts).

import { useSyncExternalStore } from 'react';
import { client } from '../board-client.ts';
import * as chat from '../chat/index.ts';
import { underAnswer } from '../chat/index.ts';
import { boardWithEdits, whyNotThere } from '../client.ts';
import { openSettingsFrom } from '../components/Chrome.tsx';
import { offeredEntries } from '../components/settings-entries.ts';
import { chooseLanguage, setTimezone, showFirstSteps } from '../entry/index.ts';
import { navigate } from '../hooks.ts';
import { toChat } from '../parts/to-chat.ts';
import { canReach } from '../rules/workspace.ts';
import { entryName, settingsOfPath } from '../settings-place.ts';
import { ContentsChanged, ProposedChanges } from '../tile/index.ts';

const useClient = () => useSyncExternalStore(client.subscribe, client.getState);

// --- what the chat knows of the page, and what the page does for it ---

function tellAround(): void {
  const state = client.getState();
  const now: chat.Around = {
    board: boardWithEdits(state),
    onHub: state.workspaceMode === 'hub',
    noBuilder: state.noBuilder,
    hears: state.mailOptions?.voice === true,
    notThere: whyNotThere(state),
    // One of the gallery is no card of the chat's.
    tryingLook: typeof state.tryingLook === 'string' ? state.tryingLook : null,
  };
  const before = chat.around.get();
  if ((Object.keys(now) as (keyof chat.Around)[]).some((key) => now[key] !== before[key])) chat.around.set(now);
}
client.subscribe(tellAround);
tellAround();

chat.page.fill({
  tryLook: (name) => client.tryLook(name),
  spokenWords: (sound) => client.spokenWords(sound),
  settingsPage: (name) => {
    const state = client.getState();
    const entry = settingsOfPath(`/settings/${name}`)?.entry;
    return entry && offeredEntries(state, entry).includes(entry) ? { entry, title: entryName(entry, state), open: () => openSettingsFrom(entry) } : null;
  },
  setTimezone,
  setSleep: (on) => client.setSleep(on),
  setLanguage: (language) => chooseLanguage(language, client.getState().board?.mode === 'server'),
});

// --- what other areas ask of it ---

toChat.fill({
  useDock: chat.useBoardChat,
  usePageDock: (options) =>
    chat.useChatDock({
      ...options,
      onAgents: () => openSettingsFrom('agents'),
      onInternet: () => openSettingsFrom('agent'),
      onFirstSteps: () => {
        showFirstSteps('ai');
        navigate('/');
      },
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
    const state = useClient();
    return run && contents?.length ? <ContentsChanged run={run} contents={contents} online={canReach(state.board?.workspace)} /> : null;
  },
});
underAnswer.add({
  at: 'proposed',
  OfAnswer: ({ message: { run, proposed } }) => (run && proposed?.length ? <ProposedChanges run={run} proposed={proposed} /> : null),
});
