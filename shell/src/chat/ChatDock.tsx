// The chat of a page: the dock's button, which says what the closed chat has to say, and the panel that it opens. Cmd+K on
// Apple systems opens and closes it too.

import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { AlertIcon, ChatIcon, CheckIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { useLook } from '../look/index.ts';
import { useHeld } from '../parts/held.ts';
import type { ChatDock, ChatDockOptions } from '../parts/to-chat.ts';
import type { StyleLook } from '../shared/index.ts';
import { chatShortcutLabel, useChatShortcut } from '../parts/shortcut.ts';
import { wall } from '../parts/wall.ts';
import { useShownBoard } from './around.ts';
import { ChatPanel, useChatSoon } from './ChatPanel.tsx';
import { conversations } from './conversations.ts';
import { useBarStays, useDockGivesWay, useDockStepsAside } from './dock-place.ts';
import { putInto } from './input.ts';
import { reports } from './reports.ts';
import { choose, shown } from './shown.ts';
import { useOpening } from './use-opening.ts';

/** What the closed chat has to say: a run goes, or the person's last one ended with an answer or without. */
type ChatNews = 'working' | 'answered' | 'failed' | null;

const CHAT_NEWS: Record<Exclude<ChatNews, null>, () => string> = {
  working: () => t('Working…'),
  answered: () => t('Answer ready'),
  failed: () => t('Didn’t work'),
};

function useNews(): ChatNews {
  const { views } = useHeld(conversations);
  const { runs, ended } = useHeld(shown);
  if (Object.values(views).some(({ run }) => run) || Object.keys(runs).length > 0) return 'working';
  return ended && (ended.ok ? 'answered' : 'failed');
}

/**
 * The dock's button, shown only while the chat is closed (the open panel has its own close). It says
 * in words that a run goes and how the person's last one ended, until the chat opens; its dot, while a
 * run goes or a routine's report waits unread. Its name holds the same words, after "Chat"; how a run
 * ended is also said by itself (`role="status"`). As a `prompt` (looks.ts, `chat`) it has a line's room
 * and says what one can write there, or its news.
 */
function ChatButton({ ref, news, prompt, onOpen }: { ref?: Ref<HTMLButtonElement>; news: ChatNews; prompt: boolean; onOpen: () => void }) {
  const report = Object.keys(useHeld(reports)).length > 0;
  const shortcut = chatShortcutLabel();
  const words = news ? CHAT_NEWS[news]() : null;
  const asks = prompt ? t('Ask a question or say what to change') : null;
  const said = words ?? (report ? t('A message from a routine') : asks);
  const running = news === 'working';
  return (
    <>
      <button ref={ref} type="button" className="button chat-button" data-news={news ?? undefined} aria-label={said ? t('Chat: {state}', { state: said }) : t('Chat')} onClick={onOpen}>
        {news === 'failed' ? <AlertIcon size={14} /> : news === 'answered' ? <CheckIcon size={14} /> : <ChatIcon size={14} />}
        <span>{(prompt ? said : words) ?? t('Chat')}</span>
        {/* i18n-ignore: the shortcut's badge, on Apple systems only (shortcut.ts), hidden from screen readers. */}
        {shortcut && <kbd className="chat-button-kbd" aria-hidden="true">{shortcut}</kbd>}
        {running ? <span className="chat-button-dot" aria-hidden="true" /> : report && !words && <span className="chat-button-dot" data-report="" aria-hidden="true" />}
      </button>
      <span className="sr-only" role="status">
        {words && !running ? t('Chat: {state}', { state: words }) : ''}
      </span>
    </>
  );
}

/** The dock at its place: on the page, or in an opened tile's sheet, where it is drawn anew. */
function Dock({ place, news, children }: { place: StyleLook['chat']; news: ChatNews; children: ReactNode }) {
  const [wrap, setWrap] = useState<HTMLDivElement | null>(null);
  // A prompt is the foot of the screen, not a part that lies over a tile.
  useDockGivesWay(place === 'prompt' ? null : wrap);
  useDockStepsAside(place === 'bar' ? wrap : null, news);
  return (
    <div ref={setWrap} className="board-dock-wrap">
      <nav className="board-dock" data-floats="" aria-label={t('Board controls')}>
        {children}
      </nav>
    </div>
  );
}

/** Whether the page can have a chat: not a board without accounts, nor a wall (wall.ts), which has no chat to show. */
const useCanChat = (): boolean => useShownBoard()?.mode === 'server' && !wall;

export function useChatDock({ onShow, tokens, ...options }: ChatDockOptions): ChatDock {
  const board = useShownBoard();
  const there = useCanChat();
  useChatSoon(there);
  const button = useRef<HTMLButtonElement>(null);
  const { open, show, close } = useOpening(there, button);
  // The panel came in once since the chat opened: when it moves (into an opened tile's sheet, and out
  // again) it is drawn anew in its new place, and stands there without coming in again.
  const cameIn = useRef(false);
  useEffect(() => {
    if (!open) cameIn.current = false;
  }, [open]);

  const { ended, asked } = useHeld(shown);
  const toggle = () => {
    if (open) close();
    else if (ended) {
      // "Answer ready" opens on that answer, wherever it was asked for.
      choose(ended.conversation);
      show();
    } else if (onShow?.() !== true) show();
  };
  // Never while typing (shortcut.ts); also while the dock is not shown.
  useChatShortcut(there, toggle);
  // A tile's or a folder's menu asked for its chat: it opens, on that chat. Only an ask made while this page is there.
  const askedBefore = useRef(asked);
  useEffect(() => {
    if (asked === askedBefore.current) return;
    askedBefore.current = asked;
    if (there) show();
  }, [asked, there, show]);

  const place = useLook(tokens).chat;
  const news = useNews();
  const inBar = useBarStays() && there && place === 'bar';
  // While the chat is open the dock is not there: the panel has its own close.
  const docked = board?.mode === 'server' && !open;
  const chatButton = <ChatButton ref={button} news={news} prompt={place === 'prompt'} onOpen={toggle} />;
  return {
    open: there && open,
    show,
    close,
    inBar,
    bar: inBar && docked ? chatButton : null,
    dock: docked && (
      <Dock place={place} news={news}>
        {chatButton}
      </Dock>
    ),
    panel: there && open && <ChatPanel {...options} tokens={tokens} onClose={close} still={cameIn.current} onIn={() => void (cameIn.current = true)} />,
  };
}

/** The chat on the board: it opens too when somebody put something into its input, from here or from another page. */
export function useBoardChat(options: ChatDockOptions): ChatDock {
  const chat = useChatDock(options);
  const put = useHeld(putInto);
  const there = useCanChat();
  const { show } = chat;
  useEffect(() => {
    if (put && there) show();
  }, [put, there, show]);
  return chat;
}
