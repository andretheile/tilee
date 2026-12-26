// The head of the open chat: the way back, the tabs of the assistant and the builder with what is new in them, and what
// can be done with the conversation.

import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { BackIcon, ChatIcon, CloseIcon, PlusIcon, SpinnerIcon, TermsIcon, WrenchIcon } from '../components/icons.tsx';
import { session } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import { hasAssistantHere } from '../rules/assistants.ts';
import { useKept, type Conversation, type TileChat } from '../server/index.ts';
import { CONVERSATIONS, conversationMode, type ChatMode } from '../shared/index.ts';
import { useShownBoard } from './around.ts';
import { beginAnew, conversations, tileChats } from './conversations.ts';
import { reports } from './reports.ts';
import { choose, shown } from './shown.ts';

// Getters: the words are read in the page's language when they are shown.
const TABS: Record<ChatMode, { readonly label: string; icon: (p: { size?: number }) => ReactNode; readonly fresh: string }> = {
  assistant: {
    get label() {
      return t('Assistant');
    },
    icon: ChatIcon,
    get fresh() {
      return t('New conversation with the assistant: it starts fresh; earlier messages stay here');
    },
  },
  builder: {
    get label() {
      return t('Builder');
    },
    icon: WrenchIcon,
    get fresh() {
      return t('New conversation with the builder: it starts fresh; earlier messages stay here');
    },
  },
};

/** Whether something in a conversation waits to be read, for the marks at the tabs and in the menu. */
export function useIsNew(): (conversation: Conversation) => boolean {
  const { unseen } = useHeld(shown);
  const unread = useHeld(reports);
  return (conversation) => unseen.has(conversation) || unread[conversation] !== undefined;
}

/** What an arrow, Home or End at a tab leads to. */
function tabBy(key: string, modes: readonly ChatMode[], mode: ChatMode): ChatMode | undefined {
  const index = modes.indexOf(mode);
  if (key === 'Home') return modes[0];
  if (key === 'End') return modes.at(-1);
  return modes[(index + (key === 'ArrowRight' ? 1 : modes.length - 1)) % modes.length];
}

function Tabs() {
  const { tab } = useHeld(shown);
  const { views } = useHeld(conversations);
  const isNew = useIsNew();
  const { noBuilder } = session.use();
  const ofTiles = useKept(tileChats).value?.tileChats.map(({ conversation }) => conversation) ?? [];
  const mode = conversationMode(tab);
  // The assistant's tab goes back to the chat it showed last, the board's or a tile's.
  const lastAssistant = useRef<Conversation>('assistant');
  if (mode === 'assistant') lastAssistant.current = tab;
  const buttons = useRef<Partial<Record<ChatMode, HTMLButtonElement | null>>>({});
  // Without the builder the assistant's tab is the only one.
  const modes: readonly ChatMode[] = noBuilder ? CONVERSATIONS.filter((one) => one !== 'builder') : CONVERSATIONS;
  // A tab's marks stand for all of its conversations.
  const ofMode = (one: ChatMode): Conversation[] => (one === 'assistant' ? ['assistant', ...ofTiles] : ['builder']);
  const goTo = (next: ChatMode) => choose(next === 'assistant' && ofTiles.includes(lastAssistant.current) ? lastAssistant.current : next);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = tabBy(event.key, modes, mode);
    if (!next) return;
    goTo(next);
    buttons.current[next]?.focus();
  };
  return (
    <div className="chat-tabs" role="tablist" aria-label={t('Conversations')} onKeyDown={onKeyDown}>
      {modes.map((one) => {
        const { label, icon: Icon } = TABS[one];
        const selected = one === mode;
        return (
          <button
            key={one}
            ref={(el) => {
              buttons.current[one] = el;
            }}
            type="button"
            role="tab"
            id={`chat-tab-${one}`}
            className="chat-tab"
            aria-selected={selected}
            aria-controls={`chat-view-${one}`}
            tabIndex={selected ? 0 : -1}
            data-conversation={one}
            onClick={() => goTo(one)}
          >
            <Icon size={14} />
            <span>{label}</span>
            {ofMode(one).some((conversation) => views[conversation]?.run) && (
              <span className="chat-tab-running" title={t('Working')} aria-label={t('working')}>
                <SpinnerIcon size={11} />
              </span>
            )}
            {/* Of the one that is open, the menu under it says where something is new. */}
            {!selected && ofMode(one).some(isNew) && <span className="chat-tab-dot" aria-label={t('new')} />}
          </button>
        );
      })}
    </div>
  );
}

interface Props {
  /** The tile chat that shows, if it is one. */
  tileChat: TileChat | null;
  under?: string;
  onKnows: () => void;
  onClose: () => void;
}

export function ChatHead({ tileChat, under, onKnows, onClose }: Props) {
  const { tab } = useHeld(shown);
  const isLoaded = useHeld(conversations).views[tab] !== undefined;
  const board = useShownBoard();
  const { onHub } = session.use();
  const mode = conversationMode(tab);
  // Whose chat this is, for a screen reader; the switch and the menu under it show it.
  const heading = tileChat?.title ?? (mode === 'builder' ? t('Builder') : t('Assistant'));
  const knows = tileChat ? t('What “{title}” knows', { title: heading }) : t('What your assistant knows');
  return (
    <header className="chat-head">
      {/* On a phone the chat is the whole screen: the way back, to what lies under it, is at its start. */}
      <button type="button" className="chat-back" aria-label={under ? t('Back to {board}', { board: under }) : t('Back to the board')} onClick={onClose}>
        <BackIcon size={16} />
      </button>
      <h2 className="sr-only">{heading}</h2>
      <Tabs />
      <div className="chat-head-actions">
        {/* What this assistant knows: the board's, or the tile's or folder's whose chat this is. */}
        {mode === 'assistant' && board && hasAssistantHere(board, onHub) && (
          <button type="button" className="icon-button" aria-label={knows} title={knows} aria-haspopup="dialog" onClick={onKnows} data-testid="chat-knows">
            <TermsIcon size={15} />
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={t('New conversation')}
          title={tileChat ? t('New conversation in this tile chat: it starts fresh; earlier messages stay here') : TABS[mode].fresh}
          disabled={!isLoaded}
          onClick={() => void beginAnew(tab).catch(() => {})}
        >
          <PlusIcon size={15} />
        </button>
        <button type="button" className="icon-button chat-close" aria-label={t('Close the chat')} onClick={onClose}>
          <CloseIcon size={14} />
        </button>
      </div>
    </header>
  );
}
