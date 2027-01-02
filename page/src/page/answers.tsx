// What the areas have under an answer in the chat. It loads with the conversation (page/chat.tsx), as nothing else shows it.

import { board } from '../board/index.ts';
import { ChangedOffer, FoundTiles, MergedTile, PreparedCopy, underAnswer } from '../chat/index.ts';
import { FitCards, fits, PlaybooksChanged, RoutineCards, routines } from '../day/index.ts';
import { ChangedHint, ChatCopy, MergedHint, OfferCards } from '../gallery/index.ts';
import { canReach } from '../rules/workspace.ts';
import { PreparedAskCards } from '../sharing/index.ts';
import { ContentsChanged, ProposedChanges } from '../tile/index.ts';
import { AskedKeys, JobRequestCards, loadProjects, SettingProposalsOf } from '../workbench/index.ts';
import { useWorkspace } from '../workspace/index.ts';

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

underAnswer.add({ at: 'routines', load: () => void routines.load(), OfRun: RoutineCards });
underAnswer.add({ at: 'rules', load: () => void fits.load(), OfRun: FitCards });
underAnswer.add({ at: 'playbooks', OfAnswer: ({ message: { playbooks }, titleOf }) => playbooks && playbooks.length > 0 && <PlaybooksChanged names={playbooks} titleOf={titleOf} /> });

underAnswer.add({ at: 'asks', OfRun: PreparedAskCards });

// What the builder asks to start stands there while it still works, too.
underAnswer.add({ at: 'jobs', OfRun: JobRequestCards, atOnce: true });
underAnswer.add({ at: 'project-settings', load: () => void (board.get()?.mode === 'server' && loadProjects()), OfRun: SettingProposalsOf });
underAnswer.add({ at: 'keys', OfAnswer: AskedKeys });

FoundTiles.fill(OfferCards);
PreparedCopy.fill(ChatCopy);
ChangedOffer.fill(ChangedHint);
MergedTile.fill(MergedHint);
