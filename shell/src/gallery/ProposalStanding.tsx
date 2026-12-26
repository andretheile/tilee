// Where a person's proposal for everyone stands: on their card in the gallery, and among their tile's copies for others.

import { useAction } from '../action.ts';
import { SpinnerIcon } from '../components/icons.tsx';
import { useAccount } from '../entry/index.ts';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import type { ProposalView } from '../server/index.ts';
import { ProblemList } from './ProblemList.tsx';
import { withdrawProposal } from './proposals.ts';
import { proposalStateText } from './words.ts';

/** With the administrator's sentence or the check's faults, and its link at the gallery. */
export function ProposalStanding({ proposal, className, children }: { proposal: ProposalView; className: string; children?: React.ReactNode }) {
  const admin = useAccount()?.admin === true;
  return (
    <div className={className} data-testid="proposal" data-state={proposal.state} data-proposal={proposal.id}>
      <p role="status">{proposalStateText(proposal.state, admin)}</p>
      {proposal.galleryHas !== null && (
        <p className="gallery-proposal-reason" data-testid="gallery-has">
          {t('It could not be sent: the gallery has version {version} of it already. Propose it again as the next version.', { version: proposal.galleryHas })}
        </p>
      )}
      {proposal.state === 'declined' && proposal.reason && <p className="gallery-proposal-reason">{t('The administrator wrote: “{reason}”', { reason: proposal.reason })}</p>}
      {proposal.state === 'refused' && proposal.problems.length > 0 && <ProblemList problems={proposal.problems.slice(0, 5)} />}
      {proposal.link && (
        <a className="gallery-proposal-link" href={proposal.link} target="_blank" rel="noopener noreferrer">
          {t('Open the proposal at the gallery')}
        </a>
      )}
      {children}
    </div>
  );
}

const takeBackError = (failure: unknown): string =>
  failure instanceof HubError && failure.code === 'not_waiting' ? t('It is being sent or was sent already, so it can no longer be taken back here.') : errorSentence(failure);

/** The button that takes the proposal of `entry` back while it waits, and why it could not be. */
export function TakeBack({ entry, waits, describedBy }: { entry: string; waits: boolean; describedBy?: string }) {
  const { busy, error, run } = useAction(takeBackError);
  return (
    <>
      {waits && (
        <button type="button" className="button button-small" aria-describedby={describedBy} disabled={busy !== null} onClick={() => void run(() => withdrawProposal(entry))}>
          {busy && <SpinnerIcon size={12} />} {t('Take it back')}
        </button>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
