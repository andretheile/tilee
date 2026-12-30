// The plain chat as a page: the list of conversations beside the open one, and over it on a phone.

import { useCallback, useEffect, useState } from 'react';
import { MenuIcon, NewTalkIcon } from '../parts/icons.tsx';
import { navigate } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { useLoaded } from '../server/index.ts';
import { Conversation } from './Conversation.tsx';
import { TalkList } from './TalkList.tsx';
import { talks } from './talks.ts';

export const TALK_PATH = '/chat';
const OPEN = /^\/chat\/([A-Za-z0-9_-]{8,40})\/?$/;

export function TalkPage({ path }: { path: string }) {
  const talk = OPEN.exec(path)?.[1] ?? null;
  const all = useLoaded(talks).value;
  const listed = all?.talks.find(({ id }) => id === talk);
  const title = listed?.title ?? null;
  // The list on a phone.
  const [isListOpen, setListOpen] = useState(false);
  const close = useCallback(() => setListOpen(false), []);
  const go = useCallback((to: string | null) => {
    setListOpen(false);
    navigate(to === null ? TALK_PATH : `${TALK_PATH}/${to}`);
  }, []);
  useEffect(() => {
    document.title = title ?? t('Chat');
  }, [title]);
  return (
    <div className="talk">
      <TalkList all={all} open={talk} isOpen={isListOpen} onGo={go} onClose={close} />
      <main className="talk-main">
        <header className="talk-head">
          <button type="button" className="icon-button talk-menu" aria-label={t('Conversations')} aria-expanded={isListOpen} onClick={() => setListOpen(true)}>
            <MenuIcon size={18} />
          </button>
          <h1 className="talk-title">{title ?? t('Chat')}</h1>
          <button type="button" className="icon-button talk-new-small" aria-label={t('New conversation')} disabled={talk === null} onClick={() => go(null)}>
            <NewTalkIcon size={18} />
          </button>
        </header>
        {/* A new one begins with the model of the last. */}
        <Conversation key={talk ?? 'new'} talk={talk} offers={all?.serverAi} last={talk === null ? all?.talks[0]?.model : listed?.model} onGo={go} />
      </main>
    </div>
  );
}
