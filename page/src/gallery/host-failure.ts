import { t } from '../i18n/index.ts';
import type { ProposalFailure } from '../server/index.ts';

/** Why the gallery's host did not do it, in one sentence with its status; never more of what it said than its own message. */
export function hostFailure(failure: ProposalFailure): string {
  const status = failure.status ?? '–';
  switch (failure.code) {
    case 'token':
      return t('GitHub refused the app’s key (status {status}). Check the app, its rights and its installation.', { status });
    case 'repository':
      return t('GitHub doesn’t show the repository (status {status}). Either it’s missing, or the app isn’t installed there.', { status });
    case 'redirect':
      return t('GitHub answered with a redirect (status {status}). That isn’t supported.', { status });
    case 'timeout':
      return t('GitHub didn’t answer in time. Try again later.');
    case 'too_large':
      return t('GitHub’s answer was too large. Try again later.');
    case 'network':
      return t('GitHub couldn’t be reached. Try again later.');
    case 'invalid':
      return t('GitHub answered something unexpected (status {status}).', { status });
    case 'version':
      return t('The gallery already has version {version} of this tile.', { version: failure.detail });
    case 'branch':
      return t('The branch {branch} in the gallery doesn’t belong to this suggestion.', { branch: failure.detail });
    case 'merge':
      return t('GitHub didn’t merge it (status {status}): {message}', { status, message: failure.detail || '–' });
    case 'send_time':
      return t('Sending took longer than {seconds} seconds. Try again later.', { seconds: failure.detail });
    case 'tree_truncated':
      return t('GitHub didn’t show the whole gallery, so the suggestion wasn’t sent.');
    case 'project_version':
      return t('The gallery already has version {version} of this project.', { version: failure.detail });
    default:
      return t('GitHub answered status {status}.', { status });
  }
}
