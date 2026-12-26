// The sentences of the invitations and of the places for new accounts.

import { errorSentence } from '../../error-sentence.ts';
import { formatDate, t } from '../../i18n/index.ts';
import { HubError } from '../../request.ts';
import type { Invitation, Places, Registration } from '../../server/index.ts';

/** "4 people have a board, 1 invitation is waiting, 3 places are left". */
export function placesText(places: Places): string {
  return t('{people}, {waiting}, {left}', {
    people: t('{n} person has a board|{n} people have a board', { n: places.used }),
    waiting: t('{n} invitation is waiting|{n} invitations are waiting', { n: places.held }),
    left: t('{n} place is left|{n} places are left', { n: places.left }),
  });
}

/** How new accounts come, by REGISTRATION. */
export function registrationText(registration: Registration): string {
  switch (registration) {
    case 'open':
      return t('Anyone can make an account here by themselves, and invitations work too.');
    case 'invite':
      return t('Only people with an invitation can make an account.');
    case 'closed':
      return t('Nobody can make a new account now, not even with an invitation. People who have a board can still sign in.');
  }
}

/** "4 December". */
export function dayText(iso: string): string {
  return formatDate(iso, { day: 'numeric', month: 'long' });
}

export function joinedText(iso: string, now: number): string {
  const day = new Date(iso);
  const today = new Date(now);
  if (day.toDateString() === today.toDateString()) return t('joined today');
  return t('joined {date}', { date: dayText(iso) });
}

export function errorText(error: unknown): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'no_places_left':
        return t('No place is left: a waiting invitation must be withdrawn first.');
      case 'registration_closed':
        return t('Invitations are switched off on this server. People who have a board can still sign in.');
      case 'invitation_ended':
        return t('That invitation was used or ran out meanwhile.');
      case 'not_admin':
        return t('Only the administrators of this server can make invitations.');
    }
  }
  return errorSentence(error);
}

/** "Withdrawn on 4 December", "Ran out on 2 December". */
export function endedText(invitation: Invitation): string {
  const withdrawn = invitation.state === 'withdrawn';
  if (!invitation.endedAt) return withdrawn ? t('Withdrawn') : t('Ran out');
  const date = dayText(invitation.endedAt);
  return withdrawn ? t('Withdrawn on {date}', { date }) : t('Ran out on {date}', { date });
}
