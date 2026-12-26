import { t } from '../i18n/index.ts';
import type { ProposalFailure } from '../server/index.ts';

/** Why the gallery's host did not do it, in one sentence with its status; never more of what it said than its own message. */
export function hostFailure(failure: ProposalFailure): string {
  const status = failure.status ?? '–';
  switch (failure.code) {
    case 'token':
      return t('GitHub refused the App’s key (status {status}), or the App may not write to the repository. Check the App and its installation.', { status });
    case 'repository':
      return t('GitHub does not show the repository to the App (status {status}): it is not there, or the App is not installed on it.', { status });
    case 'redirect':
      return t('GitHub answered with a redirect (status {status}), which is never followed.', { status });
    case 'timeout':
      return t('GitHub did not answer in time. Try again later.');
    case 'too_large':
      return t('GitHub’s answer was larger than taken. Try again later.');
    case 'network':
      return t('GitHub could not be reached. Try again later.');
    case 'invalid':
      return t('GitHub’s answer was not what was asked for (status {status}).', { status });
    case 'version':
      return t('The gallery has version {version} of this tile already, so this one was not sent.', { version: failure.detail });
    case 'branch':
      return t('A branch {branch} that is not this proposal’s is at the gallery, so it was not sent.', { branch: failure.detail });
    case 'merge':
      return t('GitHub did not merge it (status {status}): {message}', { status, message: failure.detail || '–' });
    case 'send_time':
      return t('Sending took longer than {seconds} seconds, so it stopped and waits again. Try again later.', { seconds: failure.detail });
    case 'tree_truncated':
      return t('GitHub did not list the whole gallery, so the tiles this change of a project touches cannot all be named. It was not sent.');
    case 'project_version':
      return t('The gallery has version {version} of this tile’s project already, so this one was not sent.', { version: failure.detail });
    default:
      return t('GitHub answered status {status}.', { status });
  }
}
