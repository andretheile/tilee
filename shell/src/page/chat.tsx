// Puts the chat where the page shows it, with what other areas have under its answers. It tells the chat what they know,
// does for it what is theirs, and does for them what they ask of the chat (parts/to-chat.ts).

import { useSyncExternalStore } from 'react';
import { client } from '../board-client.ts';
import * as chat from '../chat/index.ts';
import { ChangedOffer, FoundTiles, PreparedCopy, underAnswer, type OfRun } from '../chat/index.ts';
import { boardWithEdits, whyNotThere } from '../client.ts';
import { AskedKeys } from '../components/AskedKeys.tsx';
import { PreparedAskCard } from '../components/AskPrepared.tsx';
import { ChangedHint, ChatCopy } from '../components/ChatCopies.tsx';
import { ContentsChanged } from '../components/ChatContents.tsx';
import { openSettingsFrom } from '../components/Chrome.tsx';
import { JobRequestCard } from '../components/Jobs.tsx';
import { OfferCards } from '../components/OfferCards.tsx';
import { PlaybooksChanged } from '../components/Playbooks.tsx';
import { SettingProposalCard } from '../components/ProjectSettings.tsx';
import { ProposedChanges } from '../components/Proposed.tsx';
import { offeredEntries } from '../components/settings-entries.ts';
import { navigate, useThemeTokens } from '../hooks.ts';
import { toChat } from '../parts/to-chat.ts';
import { canReach } from '../rules/workspace.ts';
import { entryName, settingsOfPath } from '../settings-place.ts';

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
    tryingLook: state.tryingLook,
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
  setTimezone: (timezone) => client.setTimezone(timezone),
  setSleep: (on) => client.setSleep(on),
  setChannel: (channel, to) => client.setChannel(channel, to),
  setLanguage: (language) => client.chooseLanguage(language),
  answered: () => void client.loadNotices(),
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
        client.showFirstSteps('ai');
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

// --- what they have under its answers ---

underAnswer.add({
  at: 'contents',
  OfAnswer: ({ message: { run, contents } }) => {
    const state = useClient();
    return run && contents?.length ? <ContentsChanged run={run} contents={contents} client={client} state={state} online={canReach(state.board?.workspace)} /> : null;
  },
});
underAnswer.add({
  at: 'proposed',
  OfAnswer: ({ message: { run, proposed } }) => {
    const state = useClient();
    return run && proposed?.length ? <ProposedChanges run={run} proposed={proposed} client={client} state={state} /> : null;
  },
});
underAnswer.add({ at: 'keys', OfAnswer: (of) => <AskedKeys {...of} client={client} state={useClient()} /> });

/** The questions to other people that a run prepared, the newest first. */
function PreparedAsks({ run }: OfRun) {
  const prepared = useClient().asks?.prepared.filter((one) => one.run === run) ?? [];
  if (prepared.length === 0) return null;
  return (
    <div className="chat-proposals" data-run={run}>
      {prepared.reverse().map((one) => (
        <PreparedAskCard key={one.id} prepared={one} client={client} />
      ))}
    </div>
  );
}
underAnswer.add({ at: 'asks', OfRun: PreparedAsks });

function JobRequests({ run, titleOf }: OfRun) {
  const asked = useClient().jobs?.requests.filter((request) => request.run === run) ?? [];
  if (asked.length === 0) return null;
  return (
    <div className="chat-proposals" data-run={run}>
      {asked.map((request) => (
        <JobRequestCard key={request.id} request={request} client={client} widgetTitle={titleOf(request.widget)} />
      ))}
    </div>
  );
}
underAnswer.add({ at: 'jobs', OfRun: JobRequests, atOnce: true });

/** What a run proposes for a project's setting. */
function SettingProposals({ run }: OfRun) {
  const proposed = useClient().projects?.projects.flatMap(({ settings }) => settings.proposals.filter((proposal) => proposal.run === run)) ?? [];
  if (proposed.length === 0) return null;
  return (
    <div className="chat-proposals" data-run={run}>
      {proposed.map((proposal) => (
        <SettingProposalCard key={proposal.id} proposal={proposal} client={client} place="chat" />
      ))}
    </div>
  );
}
underAnswer.add({ at: 'project-settings', load: () => void (client.getState().projects ?? client.loadProjects()), OfRun: SettingProposals });
underAnswer.add({ at: 'playbooks', OfAnswer: ({ message: { playbooks }, titleOf }) => (playbooks?.length ? <PlaybooksChanged names={playbooks} titleOf={titleOf} client={client} /> : null) });

/** The board's look, for the previews of tiles. */
const useTokens = () => useThemeTokens(boardWithEdits(useClient())?.theme);
FoundTiles.fill((found) => <OfferCards {...found} client={client} tokens={useTokens()} libraryStamp={useClient().libraryStamp} />);
PreparedCopy.fill((copy) => <ChatCopy {...copy} client={client} state={useClient()} tokens={useTokens()} />);
ChangedOffer.fill((tile) => <ChangedHint {...tile} client={client} state={useClient()} />);
