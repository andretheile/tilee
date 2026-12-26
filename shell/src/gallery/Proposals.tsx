// The settings' part "Proposed for everyone", for administrators of a hub with the gallery's App. How the App stands in one
// sentence when it does not work, then every proposal with its tile's title, the handle, when, and where it stands. One
// that is opened is in ProposalOpened.tsx.

import { useEffect } from 'react';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { fullTime, relativeTime, useNow } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import { useAnswer } from '../parts/use-answer.ts';
import type { AdminProposal } from '../server/index.ts';
import { hostFailure } from './host-failure.ts';
import { useLibraryNews } from './news.ts';
import { openProposal } from './open-proposal.ts';
import { ProposalOpened } from './ProposalOpened.tsx';
import { adminProposals, decisionError } from './proposals.ts';
import { Failed } from './Stage.tsx';
import { proposalStateText } from './words.ts';

export function ProposalsSettings() {
  const { value: data, error, again } = useAnswer(adminProposals, [useLibraryNews()]);
  const open = useHeld(openProposal);
  useEffect(() => () => openProposal.set(null), []);
  if (!data) return error ? <p className="share-hint settings-body">{decisionError(error)}</p> : <LoadingRows />;
  if (open) return <ProposalOpened id={open} onBack={() => openProposal.set(null)} onChanged={again} />;
  const { account, proposals } = data;
  return (
    <div className="settings-body proposals" data-testid="proposals">
      {account.failure && (
        <p className="dialog-notice" role="alert" data-testid="account-failure">
          {hostFailure(account.failure)}
        </p>
      )}
      <Failed>{error ? decisionError(error) : null}</Failed>
      {proposals.length === 0 ? (
        <p className="share-hint">{t('Nothing is proposed yet.')}</p>
      ) : (
        <ul className="inv-list" aria-label={t('Proposed for everyone')}>
          {proposals.map((proposal) => (
            <ProposalRow key={proposal.id} proposal={proposal} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ProposalRow({ proposal: { id, of, state, title, handle, madeAt, checkFailedAt } }: { proposal: AdminProposal }) {
  const when = relativeTime(madeAt, useNow(60_000));
  return (
    <li className="inv proposal-row" data-state={state} data-proposal={id}>
      <span className="inv-text">
        <span className="inv-name">{title}</span>
        <span className="inv-sub" title={fullTime(madeAt)}>
          {of === 'look'
            ? handle
              ? t('A look by {handle}, {when}', { handle, when })
              : t('A look by a deleted account, {when}', { when })
            : handle
              ? t('by {handle}, {when}', { handle, when })
              : t('by a deleted account, {when}', { when })}
        </span>
        <span className="inv-sub">
          {proposalStateText(state, true)}
          {checkFailedAt && ` ${t('The gallery has not answered since {when}.', { when: fullTime(checkFailedAt) })}`}
        </span>
      </span>
      <button type="button" className="button button-small" onClick={() => openProposal.set(id)}>
        {t('Open')}
      </button>
    </li>
  );
}
