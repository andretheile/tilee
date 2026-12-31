// Stage 3 of a copy's way to others: the entry in this server's gallery proposed for the gallery for everyone, or where
// its proposal stands. A proposal whose send failed because the gallery has the version already waits with that said, and
// is proposed again here as the next version, which replaces the waiting one. The version named here is the gallery's own,
// which has nothing to do with how often the tile was offered on this server.

import { LoadingRows } from '../parts/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import type { LibraryEntryFull, ProposalView } from '../server/index.ts';
import { EveryoneForm } from './EveryoneForm.tsx';
import { ProposalStanding, TakeBack } from './ProposalStanding.tsx';
import { withdrawProposal } from './proposals.ts';
import { Failed, Stage, type StageState } from './Stage.tsx';
import { proposalOpen } from './words.ts';

interface Props {
  /** The tile is in this server's gallery as its copy is now. */
  offered: boolean;
  /** Its entry with its proposal and card; null while it loads. */
  entry: LibraryEntryFull | null;
  loadError: string | null;
  carried: unknown;
  working: boolean;
  onPin: () => void;
  onStale: () => void;
}

export function EveryoneStage({ offered, entry, loadError, ...form }: Props) {
  if (offered && !entry) {
    return (
      <Stage n={3} stage="everyone" state="open" title={everyoneTitle()}>
        {loadError ? <Failed>{loadError}</Failed> : <LoadingRows />}
      </Stage>
    );
  }
  return (
    <ForEveryone n={3} offered={offered && entry} proposal={entry?.proposal ?? null} takeBack={withdrawProposal}>
      {entry && <EveryoneForm key={`${entry.id}@${entry.version}`} entry={entry} {...form} />}
    </ForEveryone>
  );
}

const everyoneTitle = () => t('In the gallery for everyone');

interface ForEveryoneProps {
  n: number;
  /** What is in this server's gallery as it is now; nothing: it cannot be proposed yet. */
  offered: { id: string; version: number } | false | null;
  /** The last proposal of it. */
  proposal: ProposalView | null;
  takeBack: (id: string) => Promise<unknown>;
  /** The form that proposes it, where it can be. */
  children: React.ReactNode;
}

/** The last stage of what is offered here, a tile's copy or a look: the form that proposes it, or where that stands. */
export function ForEveryone({ n, offered, proposal, takeBack, children: propose }: ForEveryoneProps) {
  const stage = (state: StageState, children: React.ReactNode) => (
    <Stage n={n} stage="everyone" state={state} title={everyoneTitle()}>
      {children}
    </Stage>
  );
  if (!offered) return stage('later', <p className="share-hint">{t('Public, under an open licence. Possible once it is in this server’s gallery.')}</p>);
  const standing = proposal && <ProposalStanding proposal={proposal} className="copy-proposal" />;
  if (proposal && proposalOpen(proposal)) {
    // One of an older version waits when the newer one could not be proposed with its offer.
    const again = proposal.state === 'waiting' && (proposal.galleryHas !== null || proposal.entryVersion < offered.version);
    return stage(
      again ? 'open' : 'waits',
      <>
        {standing}
        <TakeBack takeBack={() => takeBack(offered.id)} waits={proposal.state === 'waiting'} />
        {again && propose}
      </>,
    );
  }
  if (proposal?.state === 'merged' && proposal.entryVersion === offered.version) return stage('done', standing);
  return stage(
    'open',
    <>
      {standing}
      {propose}
    </>,
  );
}
