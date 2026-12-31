// The two addresses of an account whose server has an AI of its own for it: the board, and the plain chat, which only talks.
// Both are for the same sign-in, and each can stand on a phone's home screen by itself.

import type { ReactNode } from 'react';
import { BoardMark, ChatIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';

/** The plain chat's page. It is another one than the board's, so it opens beside it. */
export const PLAIN_CHAT = '/chat';

export function TwoLinks() {
  return (
    <section className="two-links" aria-label={t('Your two links')} data-testid="two-links">
      <h2 className="two-links-title">{t('Your two links')}</h2>
      <ul>
        <Way to="/" icon={<BoardMark size={18} />} name={t('Your board')} about={t('Tiles, your day, and an assistant that works with them.')} />
        <Way to={PLAIN_CHAT} icon={<ChatIcon size={18} />} name={t('Plain chat')} about={t('Just talk with the AI of this server, without your board.')} />
      </ul>
      <p className="two-links-note">{t('You sign in to both with the same account. On a phone, you can put each on the home screen.')}</p>
    </section>
  );
}

function Way({ to, icon, name, about }: { to: string; icon: ReactNode; name: string; about: string }) {
  const { host, origin } = window.location;
  return (
    <li>
      <a href={`${origin}${to}`} target={to === PLAIN_CHAT ? '_blank' : undefined} rel="noopener">
        <span className="two-links-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="two-links-text">
          <span className="two-links-name">{name}</span>
          <span className="two-links-about">{about}</span>
          <span className="two-links-address">{to === '/' ? host : `${host}${to}`}</span>
        </span>
      </a>
    </li>
  );
}
