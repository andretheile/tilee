// What the server asks of its administrators. Only they read these: a workspace is called one here.

import { hostFailure, openProposal } from '../../gallery/index.ts';
import { retryWorkspace } from '../../entry/index.ts';
import { relativeTime } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { openSettings, type WordsOf } from './words.ts';

type Kind = 'admin-proposal' | 'admin-workspace-failed' | 'admin-removal' | 'admin-terms' | 'admin-gallery-account';

export const administratorNotices: WordsOf<Kind> = {
  'admin-proposal': (notice) => ({
    title: t('“{title}” is suggested for everyone', { title: notice.title }),
    sentence: notice.of === 'look' ? t('A look by @{handle}.', { handle: notice.handle }) : t('By @{handle}.', { handle: notice.handle }),
    action: {
      label: t('Open suggestions'),
      run: () => {
        openSettings('proposals');
        openProposal.set(notice.proposal);
      },
    },
  }),
  'admin-workspace-failed': (notice) => ({
    title: t('The workspace of @{handle} couldn’t be set up', { handle: notice.handle }),
    sentence: notice.isUnreached ? t('It can’t reach the server. A firewall there may be blocking Docker.') : null,
    action: { label: t('Try again'), stays: true, run: () => retryWorkspace(notice.handle) },
  }),
  'admin-removal': (notice, { now }) => ({
    title: t('Remove the workspace of @{handle} by hand', { handle: notice.handle }),
    sentence: t('The account was deleted {when}, but its workspace couldn’t be removed.', { when: relativeTime(notice.deletedAt, now) }),
    action: { label: t('Open Accounts'), run: () => openSettings('accounts', '[data-testid="workspace-removals"]') },
  }),
  'admin-terms': (notice) => ({
    title: t('{n} person hasn’t accepted the terms of use|{n} people haven’t accepted the terms of use', { n: notice.count }),
    sentence: null,
    action: { label: t('Open Accounts'), run: () => openSettings('accounts', '[data-testid="terms-missing"]') },
  }),
  'admin-gallery-account': (notice) => ({
    title: t('The gallery account isn’t working'),
    sentence: hostFailure(notice.failure),
    action: { label: t('Open suggestions'), run: () => openSettings('proposals') },
  }),
};
