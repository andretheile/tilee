// The calls about the gallery for everyone: the person's own entry proposed for it, and the proposals of all for the
// administrators, who send them. Only a hub with the gallery's App has them.

import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import { ask, askOnce, type AdminProposal, type AdminProposalFull, type AdminProposalsResponse, type ContributionRequest, type ContributionResponse, type ContributionStanding, type ProposalFailure, type ProposalRequest } from '../server/index.ts';
import { hostFailure } from '../words/gallery-host.ts';

/** Before the folder of one's own entry is made: whether its project goes with it, and the gallery's purpose of it. */
export const contributionStanding = (id: string): Promise<ContributionStanding> => askOnce('GET /api/library/{id}/contribution', { id });

/**
 * Makes the folder of an idea from one's own entry; the hub answers its files and their hash, and sends nothing
 * anywhere. 422 `not_shareable` carries `problems` and `files`.
 */
const contribute = (id: string, body: ContributionRequest): Promise<ContributionResponse> => askOnce('POST /api/library/{id}/contribution', { id, body });

/** Makes the idea's folder as the gallery would hold it, and proposes exactly it, by its hash, for the administrator to send. */
export async function propose(id: string, idea: ContributionRequest): Promise<void> {
  const { hash } = await contribute(id, idea);
  const body: ProposalRequest = { ...idea, hash };
  await askOnce('POST /api/library/{id}/proposal', { id, body });
}

/** Takes back the proposal of one's own entry while it waits. */
export const withdrawProposal = (id: string): Promise<unknown> => askOnce('DELETE /api/library/{id}/proposal', { id });

/** Every proposal, and how the App stands at the gallery's host. */
export const adminProposals = (): Promise<AdminProposalsResponse> => ask('GET /api/admin/proposals');

/** One with its files, its example and its preview. */
export const adminProposal = (id: string): Promise<AdminProposalFull> => ask('GET /api/admin/proposals/{id}', { id });

export type Decision = 'send' | 'merge' | 'decline';

/** Sends, merges or declines it; 409 `send_failed` and `merge_failed` carry `failure` and `proposal`. */
export async function decide(id: string, decision: Decision, reason: string): Promise<AdminProposal> {
  const answer =
    decision === 'decline'
      ? await askOnce('POST /api/admin/proposals/{id}/decline', { id, body: reason ? { reason } : {} })
      : decision === 'send'
        ? await askOnce('POST /api/admin/proposals/{id}/send', { id })
        : await askOnce('POST /api/admin/proposals/{id}/merge', { id });
  return answer.proposal;
}

/** Why the administrators' list, a proposal or a decision did not come. */
export function decisionError(error: unknown): string {
  if (!(error instanceof HubError)) return errorSentence(error);
  const failure = error.details.failure as ProposalFailure | undefined;
  switch (error.code) {
    case 'send_failed':
    case 'merge_failed':
      return failure ? hostFailure(failure) : errorSentence(error);
    case 'sending':
      return t('It is being sent right now.');
    case 'not_waiting':
      return t('It does not wait for an answer any more.');
    case 'not_sent':
      return t('It is not open at the gallery.');
    case 'invalid_reason':
      return t('A reason is plain text on one line, at most 300 characters.');
    case 'unknown_proposal':
      return t('That proposal is not there any more.');
    default:
      return errorSentence(error);
  }
}
