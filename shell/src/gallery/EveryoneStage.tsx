// Stage 3 of a copy's way to others: the entry in this server's gallery proposed for the gallery for everyone, or where
// its proposal stands. A proposal whose send failed because the gallery has the version already waits with that said, and
// is proposed again here as the next version, which replaces the waiting one.

import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import type { LibraryEntryFull } from '../server/index.ts';
import { EveryoneForm } from './EveryoneForm.tsx';
import { ProposalStanding, TakeBack } from './ProposalStanding.tsx';
import { Failed, Stage, type StageState } from './Stage.tsx';
import { proposalOpen } from './words.ts';

interface Props {
  /** The tile is in this server's gallery as its copy is now. */
  offered: boolean;
  /** Its entry with its proposal and card; null while it loads. */
  entry: LibraryEntryFull | null;
  loadError: string | null;
  carried: string | null;
  working: boolean;
  onPin: () => void;
  onStale: () => void;
}

export function EveryoneStage({ offered, entry, loadError, ...form }: Props) {
  const stage = (state: StageState, children: React.ReactNode) => (
    <Stage n={3} stage="everyone" state={state} title={t('In the gallery for everyone')}>
      {children}
    </Stage>
  );
  if (!offered) return stage('later', <p className="share-hint">{t('Public, under an open licence. Possible once it is in this server’s gallery.')}</p>);
  if (!entry) return stage('open', loadError ? <Failed>{loadError}</Failed> : <LoadingRows />);

  const propose = <EveryoneForm key={`${entry.id}@${entry.version}`} entry={entry} {...form} />;
  const proposal = entry.proposal ?? null;
  const standing = proposal && <ProposalStanding proposal={proposal} className="copy-proposal" />;
  if (proposal && proposalOpen(proposal)) {
    const again = proposal.state === 'waiting' && proposal.galleryHas !== null;
    return stage(
      again ? 'open' : 'waits',
      <>
        {standing}
        <TakeBack entry={entry.id} waits={proposal.state === 'waiting'} />
        {again && propose}
      </>,
    );
  }
  if (proposal?.state === 'merged' && proposal.entryVersion === entry.version) return stage('done', standing);
  return stage(
    'open',
    <>
      {standing}
      {propose}
    </>,
  );
}
