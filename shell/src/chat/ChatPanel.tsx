// The open chat: a drawer over the board on wide screens, a sheet from the bottom on phones. Two tabs: the assistant (the
// default) talks about the person's data and never changes tiles; the builder changes the board. Under the assistant's tab
// a menu says what its chat is about: the whole board, or a tile that has a chat of its own, each with its own history and
// session (one queue for all of them). Each conversation has its own running state and input.

import { useEffect, useState } from 'react';
import { agentOf, agents, availability, canRun, deadlines } from '../agents/index.ts';
import { chunk, loadSoon } from '../chunks.ts';
import { LoadingRows } from '../components/Skeleton.tsx';
import { useChunk, useNow, useNowUntil } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import { KnowsWindow } from '../parts/knows-window.ts';
import type { ChatDockOptions } from '../parts/to-chat.ts';
import { useKept } from '../server/index.ts';
import { AGENT_SERVICES, conversationMode } from '../shared/index.ts';
import { underAnswer, withConversation } from './cards.ts';
import { ChatHead } from './ChatHead.tsx';
import { ChatScope } from './ChatScope.tsx';
import { loadAll, tileChats } from './conversations.ts';
import type { ConversationProps } from './ConversationView.tsx';
import { shown } from './shown.ts';

const loadConversation = chunk(async () => {
  const [conversation] = await Promise.all([import('./OpenConversation.tsx'), ...withConversation.all().map((load) => load())]);
  return conversation;
});

/** The page can open its chat: what an open chat needs comes soon, and is there for the first press. */
export const useChatSoon = (canOpen: boolean): void => useEffect(() => (canOpen ? loadSoon(loadConversation) : undefined), [canOpen]);

export interface ChatPanelProps extends Omit<ChatDockOptions, 'onShow'> {
  onClose: () => void;
  /** The panel came in before, and moved: it stands where it is, without coming in again. */
  still: boolean;
  /** The panel is in. */
  onIn: () => void;
}

/**
 * Escape closes the chat when nothing lies over the page, and whenever the keyboard is in the chat, also in an opened
 * tile's sheet, which then stays (a dialog opened in the chat takes it first).
 */
function useEscape(onClose: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const active = document.activeElement;
      const panel = document.getElementById('chat-panel');
      const inner = active?.closest('dialog[open]') ?? null;
      const inChat = Boolean(active && panel?.contains(active) && (!inner || inner.contains(panel)));
      if (!inChat && document.querySelector('dialog[open]')) return;
      // The sheet the chat is in does not take this Escape as its own.
      if (inChat) event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

/** Who answers, for whoever has more than one AI to choose from. */
function WhoAnswers({ onAgents }: { onAgents: () => void }) {
  const { value: ais } = useKept(agents);
  const agent = ais?.active ? agentOf(ais.active, ais) : undefined;
  const now = Math.max(useNow(30_000), useNowUntil(deadlines(agent)));
  if (!ais?.active || Object.values(ais.agents).filter(({ signedIn }) => signedIn).length < 2) return null;
  const ready = agent?.signedIn !== false && canRun(availability(agent, now));
  return (
    <button type="button" className="chat-agent" onClick={onAgents} title={t('Your AI: connect, sign out, or choose who answers')}>
      {!ready && <span className="chat-agent-dot" aria-hidden="true" />}
      <span>{AGENT_SERVICES[ais.active]}</span>
    </button>
  );
}

/** The conversation, or in its place that it loads, or that it did not come. */
function Conversation(props: Omit<ConversationProps, 'attachments' | 'isLate'>) {
  const { part, failed, retry } = useChunk(loadConversation);
  const [isLate] = useState(part === null);
  // What the cards under an answer show; kept current from then on.
  useEffect(() => {
    if (part) for (const { load } of underAnswer.all()) load?.();
  }, [part]);
  if (part) return <part.OpenConversation {...props} isLate={isLate} />;
  const mode = conversationMode(props.conversation);
  return (
    <div className="chat-view" id={`chat-view-${mode}`} role="tabpanel" aria-labelledby={`chat-tab-${mode}`}>
      <div className="chat-log">
        {failed ? (
          <div className="chat-empty" role="alert">
            <p>{t('The chat could not be loaded. Check your connection, or reload the page.')}</p>
            <button type="button" className="button" onClick={retry}>
              {t('Try again')}
            </button>
          </div>
        ) : (
          <LoadingRows />
        )}
      </div>
    </div>
  );
}

export function ChatPanel({ onClose, still, onIn, under, ...options }: ChatPanelProps) {
  // Read once, as the panel is drawn in its place.
  const [stands] = useState(still);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the panel is in
  useEffect(() => void onIn(), []);
  // The conversations, and the agents as they are now.
  useEffect(() => {
    void loadAll();
    void agents.load();
  }, []);
  useEscape(onClose);

  const { tab } = useHeld(shown);
  const { value } = useKept(tileChats);
  const tileChat = value?.tileChats.find((one) => one.conversation === tab) ?? null;
  const [knowsOpen, setKnowsOpen] = useState(false);

  return (
    <aside id="chat-panel" className="chat-panel" aria-label={t('Chat')} data-conversation={tab} data-still={stands ? '' : undefined}>
      <ChatHead tileChat={tileChat} under={under} onKnows={() => setKnowsOpen(true)} onClose={onClose} />
      <div className="chat-scope">
        {conversationMode(tab) === 'assistant' && <ChatScope tileChat={tileChat} />}
        <WhoAnswers onAgents={options.onAgents} />
      </div>
      <Conversation {...options} conversation={tab} tileTitle={tileChat?.title ?? null} onClose={onClose} />
      {knowsOpen && <KnowsWindow set={tileChat?.widget ?? null} onClose={() => setKnowsOpen(false)} />}
    </aside>
  );
}
