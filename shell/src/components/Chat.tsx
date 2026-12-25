// Server mode: the chat with the user's agent. Two tabs: the assistant (the default) talks about the
// user's data and never changes widgets; the builder changes the board. Under the assistant's tab, a
// row of chips: the board's own assistant chat and the chats of tiles, each with its own history and
// agent session (one queue for all of them); a tile chat is opened from a list of the board's tiles
// and removed after one question. The heading says whose chat is shown. A drawer over the board on wide screens, a sheet from the bottom
// on phones. Each conversation has its own running state and input, and a dot when something
// happened in it while another one was shown. An assistant's answer can carry a
// suggestion for the builder, with a button that passes it on. The panel shows the answer as it is
// written with what the agent is doing, stop, new conversation, and a clear state when there is no
// workspace yet, the workspace is offline, no agent is connected, or the agent's login has expired.
//
// Under the answer of a run that proposed a routine, or changed one, the chat
// shows the routine in full with Allow and Discard, as the routines panel does.

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  AGENT_SERVICES,
  AGENT_NAMES,
  CHAT_COMMANDS,
  CONVERSATIONS,
  conversationMode,
  isConversation,
  folderByKey,
  folderName,
  hasPinnedWidget,
  isFolder,
  parseWidgetRef,
  runAgentLabel,
  TILE_CHATS_MAX,
  type AgentName,
  type BoardResponse,
  type ChatMessage,
  type ChatMode,
  type Conversation,
  type FitRuleInfo,
  type JobRequest,
  type PreparedAsk,
  type ProjectSettingProposal,
  type Routine,
  type ThemeTokens,
  type TileChat,
} from '../shared/index.ts';
import { useAction } from '../action.ts';
import { makePreview, MAX_FILE_BYTES, MAX_FILES, sizeText, unavailableText, uploadErrorText, uploadFile, type PendingFile } from '../attachments.ts';
import { atText, availability, canRun, deadlines, untilText } from '../availability.ts';
import { canReach, errorSentence, HubError, isWaking, neverConnected, notWoken, SUGGESTION_PREFIX, UnreachableError, type BoardClient, type ChatView, type ClientState } from '../client.ts';
import { movedByItself } from '../fit.ts';
import { fullTime, linkTo, navigate, pushedEntry, replaceSearch, searchWith, useNow, useNowUntil, usePath, useSearch } from '../hooks.ts';
import { MenuPopover, type MoreEntry, openSettingsFrom } from './Chrome.tsx';
import { noBuilderSentence } from '../i18n/errors.ts';
import { formatNumber, t } from '../i18n/index.ts';
import { COMMAND_TEXT, saidText } from '../i18n/said.ts';
import { Markdown } from './Markdown.tsx';
import { useLook } from '../look.ts';
import { settingsOfPath } from '../settings-place.ts';
import { underSheet } from '../sheet.ts';
import { chatShortcutLabel, useChatShortcut } from '../shortcut.ts';
import { useVoice } from '../voice/use-voice.ts';
import { PreparedAskCard } from './AskPrepared.tsx';
import { FitProposal } from './Fits.tsx';
import { RoutineChangeCard, RoutineProposal } from './Routines.tsx';
import { JobRequestCard } from './Jobs.tsx';
import { SettingProposalCard } from './ProjectSettings.tsx';
import { AskedKey, AskedPages, AskedSettingsCard } from './SettingsCards.tsx';
import { OfferCards } from './OfferCards.tsx';
import { ChangedHint, ChatCopy } from './ChatCopies.tsx';
import { ChatLook } from './TryLook.tsx';
import { hasAssistantHere, KnowsDialog } from './Knows.tsx';
import { PlaybooksChanged } from './Playbooks.tsx';
import { ContentsChanged } from './ChatContents.tsx';
import { ProposedChanges } from './Proposed.tsx';
import { AT_END, ChatTopics } from './ChatTopics.tsx';
import { Facts } from './Facts.tsx';
import { MicrophoneButton, VoiceLine } from './Voice.tsx';
import {
  AgentIcon,
  AlertIcon,
  BackIcon,
  ChatIcon,
  CheckIcon,
  ChevronIcon,
  ClockIcon,
  CloseIcon,
  ExternalIcon,
  FileIcon,
  GlobeIcon,
  KeyIcon,
  PaperclipIcon,
  PlugIcon,
  PlusIcon,
  SendIcon,
  SpinnerIcon,
  StopIcon,
  TermsIcon,
  TrashIcon,
  WarningIcon,
  WrenchIcon,
} from './icons.tsx';
import { shownTitle } from '../tile-names.ts';
import { wall } from '../wall.ts';
import { LoadingRows } from './Skeleton.tsx';

const TEXT_MAX = 8000;
const NO_MESSAGES: readonly ChatMessage[] = [];

// Getters: the words are read in the page's language when they are shown.
const TABS: Record<ChatMode, { readonly label: string; icon: (p: { size?: number }) => React.ReactNode; readonly fresh: string }> = {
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

/** The words of a tile chat, where they differ from the assistant's. */
const TILE_TAB = {
  get fresh() {
    return t('New conversation in this tile chat: it starts fresh; earlier messages stay here');
  },
};

/** What the closed chat has to say: a run goes, or the person's last one ended with an answer or without. */
type ChatNews = 'working' | 'answered' | 'failed' | null;

const CHAT_NEWS: Record<Exclude<ChatNews, null>, () => string> = {
  working: () => t('Working…'),
  answered: () => t('Answer ready'),
  failed: () => t('Did not work'),
};

/**
 * The dock's button, shown only while the chat is closed (the open panel has its own close). It says
 * in words that a run goes and how the person's last one ended, until the chat opens (client.ts,
 * chatEnded); its dot, while a run goes or a routine's report waits unread (chatReports). Its name
 * holds the same words, after "Chat"; how a run ended is also said by itself (`role="status"`). As a
 * `prompt` (looks.ts, `chat`) it has a line's room and says what one can write there, or its news.
 */
function ChatButton({ ref, news, report, prompt, onOpen }: { ref?: React.Ref<HTMLButtonElement>; news: ChatNews; report: boolean; prompt: boolean; onOpen: () => void }) {
  const shortcut = chatShortcutLabel();
  const words = news ? CHAT_NEWS[news]() : null;
  const asks = prompt ? t('Ask, or say what to change') : null;
  const said = words ?? (report ? t('A routine wrote to you') : asks);
  const running = news === 'working';
  return (
    <>
    <button ref={ref} type="button" className="button chat-button" data-news={news ?? undefined} aria-label={said ? t('Chat: {state}', { state: said }) : t('Chat')} onClick={onOpen}>
      {news === 'failed' ? <AlertIcon size={14} /> : news === 'answered' ? <CheckIcon size={14} /> : <ChatIcon size={14} />}
      <span>{(prompt ? said : words) ?? t('Chat')}</span>
      {/* i18n-ignore: the shortcut's badge, on Apple systems only (shortcut.ts), hidden from screen readers. */}
      {shortcut && <kbd className="chat-button-kbd" aria-hidden="true">{shortcut}</kbd>}
      {running ? (
        <span className="chat-button-dot" aria-hidden="true" />
      ) : (
        report && !words && <span className="chat-button-dot" data-report="" aria-hidden="true" />
      )}
    </button>
    <span className="sr-only" role="status">
      {words && !running ? t('Chat: {state}', { state: words }) : ''}
    </span>
    </>
  );
}

/** Tiles on the board under the pointer (a mouse or a pen) or holding the focus. */
const TILE = '.tile';
/** What goes on from the First steps card's step (Steps.tsx). */
const ONWARD = '.first-steps .first-step-actions:has(> .button)';

/**
 * At rest the dock does not hide what the person points at or works in: while the pointer (not a
 * finger) or the focus is in a tile on the board that the dock lies over, the dock gives way
 * (`data-give-way` on its wrap; the keyboard guard's label marks the dock itself, float-clear.ts). As
 * there it fades and keeps its area, so that a press aimed at Chat is never the tile's; the pointer
 * coming onto it, or leaving the tile, and the focus leaving the tile bring it back. In an opened
 * tile's sheet it stays: there it opens that tile's chat.
 *
 * Over the First steps card's button that goes on (`data-onward`), which looks like Chat's, it is out
 * of the way for everybody, a finger too: a press there is the card's.
 */
function useDockGivesWay(el: HTMLDivElement | null): void {
  useEffect(() => {
    if (!el || el.closest('.tile-sheet')) return;
    let pointed: Element | null = null;
    // The pointer on the dock: it shows, whatever has the focus.
    let onDock = false;
    let frame = 0;
    const decide = () => {
      frame = 0;
      const dock = el.firstElementChild;
      const focused = document.activeElement?.closest(TILE) ?? null;
      const box = dock?.getBoundingClientRect();
      const lies = (r: DOMRect) => box !== undefined && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
      const under = (tile: Element | null) => tile !== null && tile.isConnected && !tile.closest('.tile-sheet') && lies(tile.getBoundingClientRect());
      const onward = document.querySelector(ONWARD);
      if (onward && lies(onward.getBoundingClientRect())) el.dataset.onward = '';
      else delete el.dataset.onward;
      if (!onDock && (under(pointed) || under(focused))) el.dataset.giveWay = '';
      else delete el.dataset.giveWay;
    };
    const later = () => {
      if (!frame) frame = window.requestAnimationFrame(decide);
    };
    const over = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      onDock = event.target instanceof Node && el.contains(event.target);
      pointed = event.target instanceof Element ? event.target.closest(TILE) : null;
      later();
    };
    // The pointer left the page (into the browser's own parts).
    const left = (event: PointerEvent) => {
      if (event.relatedTarget === null && event.pointerType !== 'touch') {
        pointed = null;
        onDock = false;
        later();
      }
    };
    document.addEventListener('pointerover', over, true);
    document.addEventListener('pointerout', left, true);
    document.addEventListener('focusin', later, true);
    document.addEventListener('focusout', later, true);
    // The focus going into a tile's frame, or out of it, is the window's blur and focus.
    window.addEventListener('blur', later);
    window.addEventListener('focus', later);
    window.addEventListener('scroll', later, { capture: true, passive: true });
    window.addEventListener('resize', later);
    // The card goes on to its next step, or the tiles find their height: the page's height changes.
    const height = new ResizeObserver(later);
    height.observe(document.body);
    return () => {
      height.disconnect();
      document.removeEventListener('pointerover', over, true);
      document.removeEventListener('pointerout', left, true);
      document.removeEventListener('focusin', later, true);
      document.removeEventListener('focusout', later, true);
      window.removeEventListener('blur', later);
      window.removeEventListener('focus', later);
      window.removeEventListener('scroll', later, { capture: true });
      window.removeEventListener('resize', later);
      window.cancelAnimationFrame(frame);
      delete el.dataset.giveWay;
      delete el.dataset.onward;
    };
  }, [el]);
}

/** Where the top bar stays in view while the page scrolls (styles.css), so that the chat can stand in it. */
const BAR_STAYS = '(min-width: 721px) and (min-height: 501px)';

function subscribeBar(onChange: () => void): () => void {
  const media = window.matchMedia(BAR_STAYS);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/** A scroll of fewer pixels than this is no direction. */
const ASIDE_AFTER = 8;

/**
 * In a look that has the chat in the bar, the dock of a phone steps aside while the page scrolls down
 * (`data-aside` on its wrap) and comes back with the first scroll up, at the page's end, where the
 * last row has room above it, and when it has something new to say. It keeps its place for the
 * keyboard, which brings it back too (day.css). What the page moves by itself while tiles above find
 * their height (fit.ts) is no scroll of the person's.
 */
function useDockStepsAside(el: HTMLDivElement | null, news: ChatNews): void {
  useEffect(() => {
    if (!el || el.closest('.tile-sheet')) return;
    delete el.dataset.aside;
    let from = window.scrollY - movedByItself();
    const look = () => {
      const by = window.scrollY - movedByItself() - from;
      if (Math.abs(by) < ASIDE_AFTER) return;
      from += by;
      const at = window.scrollY;
      const end = document.documentElement.scrollHeight - window.innerHeight;
      if (by > 0 && at > 0 && at < end - ASIDE_AFTER) el.dataset.aside = '';
      else delete el.dataset.aside;
    };
    window.addEventListener('scroll', look, { passive: true });
    return () => window.removeEventListener('scroll', look);
  }, [el, news]);
}

/**
 * Opens the chat about a tile, or a folder by its key, from its menu: the chat the list in the chat's
 * head opens (client.chatAbout). None once the account has the most tile chats and this one is not
 * among them, as the list then is not there.
 */
export function chatAboutRun(client: BoardClient, key: string, title: string): (() => void) | undefined {
  const chats = client.getState().tileChats;
  if (chats && !chats.some((c) => c.widget === key) && chats.length >= TILE_CHATS_MAX) return undefined;
  return () => void client.chatAbout(key, title);
}


/** The marker of the history entry pushed while the chat is the whole screen (a phone). */
const CHAT_ENTRY = 'chat';
/** The part of the address that says the chat is open, and on which conversation: `?chat=builder`. */
const CHAT_PART = 'chat';

/** The conversation the page's address opens the chat on; null: it says nothing of a chat. */
function chatOfAddress(): Conversation | null {
  const asked = new URLSearchParams(window.location.search).get(CHAT_PART);
  return isConversation(asked) ? asked : null;
}

/** Where the chat is the whole screen (styles.css): there it has a history entry, and the back gesture closes it. */
const CHAT_WHOLE_SCREEN = '(max-width: 720px)';

interface ChatDockOptions {
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  tokens: ThemeTokens;
  /** Opens the agents panel. */
  onAgents: () => void;
  onInternet?: () => void;
  onFirstSteps?: () => void;
  /**
   * Runs before the chat opens from the dock (or the shortcut): chooses its conversation. `true`: it
   * asked for a chat that opens the panel itself once it is there (client.chatAbout).
   */
  onShow?: () => boolean | void;
  /** What lies under the chat, where its way back leads: an opened tile's or folder's name; the board when left out. */
  under?: string;
}

export interface ChatDock {
  open: boolean;
  /** Opens the chat as it is (its conversation chosen elsewhere). */
  show: () => void;
  close: () => void;
  /** The dock with the chat button, at the foot of the screen; also in an opened tile's sheet. */
  dock: React.ReactNode;
  /** The look has the button in the top bar here (looks.ts, `chat`): the page shows no dock of its own. */
  inBar: boolean;
  /** The button for the top bar, while `inBar`. */
  bar: React.ReactNode;
  /** The chat panel while it is open. */
  panel: React.ReactNode;
}

/**
 * The chat of a page: the dock's button, the panel and Cmd+K. On a phone, where the chat is the whole
 * screen, opening it pushes a history entry, so that the back gesture closes the chat and leaves the
 * page where it was; closing it in the page goes back over that entry, as the settings window does
 * (Board.tsx). A second close before the browser went back does not go back again. On a wide screen
 * the chat is a panel beside the page and makes no entry. When the chat closes, the focus returns to
 * what had it before, else to the chat button.
 *
 * While it is open the address says so, with its conversation (`?chat=builder`), on whichever page it
 * lies beside: a reload or a link opens the page with it. Under the settings window the address is that
 * window's alone.
 */
export function useChatDock({ board, state, client, tokens, onAgents, onInternet, onFirstSteps, onShow, under }: ChatDockOptions): ChatDock {
  const server = board.mode === 'server';
  const [linked] = useState(() => (server && !wall ? chatOfAddress() : null));
  const [open, setOpen] = useState(linked !== null);
  // The panel came in once since the chat opened: when it moves (into an opened tile's sheet, and out
  // again) it is drawn anew in its new place, and stands there without coming in again.
  const cameIn = useRef(false);
  const pushed = useRef(linked !== null && pushedEntry(CHAT_ENTRY));
  const closing = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (linked) client.setChatTab(linked === 'builder' && client.getState().noBuilder ? 'assistant' : linked);
  }, [linked, client]);

  const show = useCallback(() => {
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) opener.current = document.activeElement;
    setOpen(true);
  }, []);
  const close = useCallback(() => {
    if (closing.current) return;
    if (pushed.current && pushedEntry(CHAT_ENTRY)) {
      closing.current = true;
      window.history.back();
    } else {
      pushed.current = false;
      setOpen(false);
    }
  }, []);

  useEffect(() => {
    if (!open || pushed.current || !window.matchMedia(CHAT_WHOLE_SCREEN).matches) return;
    // The settings window has its own entry and lies over the chat; it is not left by this one.
    if (settingsOfPath(window.location.pathname) !== null) return;
    window.history.pushState({ ...underSheet(), [CHAT_ENTRY]: true }, '', window.location.href);
    pushed.current = true;
  }, [open]);

  // The address follows the chat, also onto the next page it stays open beside. After the entry above,
  // so that on a phone the entry under the chat keeps the address without it.
  const path = usePath();
  const search = useSearch();
  const conversation = state.chatTab;
  useEffect(() => {
    if (!server || wall || settingsOfPath(path) !== null) return;
    replaceSearch(searchWith(CHAT_PART, open ? conversation : null));
  }, [server, open, conversation, path, search]);

  useEffect(() => {
    const onPop = () => {
      closing.current = false;
      if (pushed.current && !pushedEntry(CHAT_ENTRY)) {
        pushed.current = false;
        setOpen(false);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Back where the focus was when the chat opened.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    cameIn.current = false;
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const back = opener.current?.isConnected ? opener.current : button.current;
    opener.current = null;
    // Only where the focus went with the panel: what the chat closed for may have taken it (First steps).
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost) back?.focus({ preventScroll: true });
  }, [open]);

  const toggle = () => {
    if (open) close();
    else if (state.chatEnded) {
      // "Answer ready" opens on that answer, wherever it was asked for.
      client.setChatTab(state.chatEnded.conversation);
      show();
    } else if (onShow?.() !== true) show();
  };
  // Cmd+K on Apple systems, never while typing (shortcut.ts); also while the dock is not shown.
  // Not on a wall (wall.ts), which has no chat to show.
  useChatShortcut(server && !wall, toggle);
  // A tile's or a folder's menu asked for its chat (client.chatAbout): it opens, on that chat. Only an
  // ask made while this page is there.
  const asked = state.chatAsked;
  const askedBefore = useRef(asked);
  useEffect(() => {
    if (asked === askedBefore.current) return;
    askedBefore.current = asked;
    if (server) show();
  }, [asked, server, show]);
  // The client learns whether the chat is open: a routine's report it shows is read (client.ts).
  useEffect(() => {
    if (!server) return;
    client.noteChatShown(open);
    return () => client.noteChatShown(false);
  }, [client, server, open]);

  // The dock's place: on the page, or in an opened tile's sheet, where it is drawn anew.
  const [wrap, setWrap] = useState<HTMLDivElement | null>(null);
  const place = useLook(tokens).chat;
  // A prompt is the foot of the screen, not a part that lies over a tile.
  useDockGivesWay(place === 'prompt' ? null : wrap);
  const barStays = useSyncExternalStore(subscribeBar, () => window.matchMedia(BAR_STAYS).matches);
  const atBar = place === 'bar';
  const inBar = server && !wall && atBar && barStays;
  const docked = server && !open;
  // While the chat is open the dock is not there: the panel has its own close.
  const news: ChatNews =
    Object.values(state.chats).some((c) => Boolean(c?.run)) || Object.keys(state.chatRuns).length > 0
      ? 'working'
      : state.chatEnded
        ? state.chatEnded.ok
          ? 'answered'
          : 'failed'
        : null;
  useDockStepsAside(atBar ? wrap : null, news);
  const chatButton = <ChatButton ref={button} news={news} report={Object.keys(state.chatReports).length > 0} prompt={place === 'prompt'} onOpen={toggle} />;
  const dock = docked ? (
    <div ref={setWrap} className="board-dock-wrap">
      <nav className="board-dock" data-floats="" aria-label={t('Board controls')}>
        {chatButton}
      </nav>
    </div>
  ) : null;
  const panel =
    server && open ? (
      <ChatPanel
        board={board}
        state={state}
        client={client}
        tokens={tokens}
        onClose={close}
        onAgents={onAgents}
        onFirstSteps={onFirstSteps}
        onInternet={onInternet}
        under={under}
        still={cameIn.current}
        onIn={() => {
          cameIn.current = true;
        }}
      />
    ) : null;
  return { open: server && open, show, close, dock, inBar, bar: inBar && docked ? chatButton : null, panel };
}

/**
 * The chat of a page around the board (Shared with me, the gallery, a tile's full view): the settings
 * and the First steps card it points to open on the board.
 */
export function usePageChat(options: Pick<ChatDockOptions, 'board' | 'state' | 'client' | 'tokens' | 'onShow'>): ChatDock {
  const { client } = options;
  return useChatDock({
    ...options,
    onAgents: () => openSettingsFrom('agents'),
    onInternet: () => openSettingsFrom('agent'),
    onFirstSteps: () => {
      client.showFirstSteps('ai');
      navigate('/');
    },
  });
}

/**
 * `no-workspace`: the board is on the hub, and there is no workspace for an agent to work in.
 * `paused` and `time-up`: nothing that needs the model runs; the chat says why and what to do.
 * `getting-ready`: a sign-in in this page ended well, and the runner has not yet said
 * that the agent is signed in; the input says so and takes nothing.
 */
type ChatStatus = 'loading' | 'no-workspace' | 'offline' | 'no-agent' | 'expired' | 'paused' | 'time-up' | 'getting-ready' | 'ready';

/** How long the chat waits for the runner's report after a sign-in before it shows what the report says. */
const GETTING_READY_MS = 60_000;

/** The one line while a message waits for the server (reach.ts): calm, and never a status code. */
const waitingForServer = () => t('The server is restarting. Your message was not sent yet; it goes as soon as the server is back.');
const waitingForWorkspace = () => t('The server is back. Your message goes as soon as your AI is back too.');

/** Why a message did not go; `agent` is the name of the agent that answers, null while none does. */
function sendErrorText(error: unknown, agent: string | null): string {
  if (error instanceof UnreachableError) return waitingForServer();
  // The message waited for the workspace's wake, which failed.
  if (notWoken(error)) return t('Your AI could not be woken, so your message was not sent. Try again in a moment.');
  if (error instanceof HubError) {
    switch (error.code) {
      case 'queue_full':
        return t('Five messages are already waiting. Send this one when your AI has caught up.');
      case 'workspace_offline':
        return t('Your AI is offline. Send the message again once it is back.');
      case 'no_active_agent':
        return t('Connect your AI first.');
      case 'not_signed_in':
        return agent ? t('Connect {agent} again first.', { agent }) : t('Connect your AI again first.');
      case 'agent_unavailable':
        // The hub says which: paused, or the time is up, and what to do, with its code.
        return error.said ? saidText(error.message, error.said) : errorSentence(error);
      case 'message_too_long':
        return t('A message may have at most {max} characters.', { max: TEXT_MAX });
      default:
        return errorSentence(error);
    }
  }
  return t("Can't reach the server. Check your connection.");
}

/** Makes the field as tall as what it holds, up to a few lines. */
function fitInput(input: HTMLTextAreaElement): void {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 168)}px`;
}

interface ChatPanelProps {
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  /** The board's theme, for the previews of offer cards. */
  tokens: ThemeTokens;
  onClose: () => void;
  /** Opens the agents panel. */
  onAgents: () => void;
  /** Opens the settings at the internet levels. */
  onInternet?: () => void;
  /** Shows the First steps card at its offer to connect an AI, for an account without a workspace. */
  onFirstSteps?: () => void;
  /** What lies under the chat: an opened tile's or folder's name; the board when left out. */
  under?: string;
  /** The panel came in before, and moved: it stands where it is, without coming in again. */
  still: boolean;
  /** The panel is in. */
  onIn: () => void;
}

function ChatPanel({ board, state, client, tokens, onClose, onAgents, onInternet, onFirstSteps, under, still, onIn }: ChatPanelProps) {
  // Read once, as the panel is drawn in its place.
  const [stands] = useState(still);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the panel is in
  useEffect(() => onIn(), []);
  const tab = state.chatTab;
  const mode = conversationMode(tab);
  const tileChats = state.tileChats ?? [];
  const tileChat = tileChats.find((c) => c.conversation === tab) ?? null;
  const tabRefs = useRef<Partial<Record<ChatMode, HTMLButtonElement | null>>>({});
  // The assistant's tab goes back to the chat it showed last, the board's or a tile's.
  const lastAssistant = useRef<Conversation>('assistant');
  if (mode === 'assistant') lastAssistant.current = tab;
  // Each conversation keeps its own draft.
  // A message that waits in the outbox (reach.ts) is still what the user wrote, also after the panel was closed;
  // so is what was typed and not sent when the panel closed. The client keeps what is typed as it is
  // typed, so that it also knows whether something waits unsent (page-build.ts).
  const [drafts, setDrafts] = useState<Partial<Record<Conversation, string>>>(() => ({
    assistant: state.outbox.assistant?.text ?? client.keptChatText('assistant') ?? '',
    builder: state.outbox.builder?.text ?? client.keptChatText('builder') ?? '',
  }));
  useEffect(() => client.keepChatText(drafts), [client, drafts]);
  // Text for the builder from the gallery or an offer card, or for the assistant from a notice:
  // into its input, as it is; nothing is sent by itself.
  const draft = state.chatDraft;
  const [draftKey, setDraftKey] = useState<{ conversation: Conversation; n: number }>({ conversation: 'builder', n: 0 });
  useEffect(() => {
    if (!draft) return;
    setDrafts((d) => ({ ...d, [draft.to]: draft.text }));
    setDraftKey((k) => ({ conversation: draft.to, n: k.n + 1 }));
    client.takeChatDraft(draft.n);
  }, [draft, client]);
  // A message the outbox delivered by itself leaves the input, unless the user wrote something else meanwhile.
  const delivered = state.delivered;
  useEffect(() => {
    if (!delivered) return;
    setDrafts((d) => ((d[delivered.conversation] ?? '').trim() === delivered.text ? { ...d, [delivered.conversation]: '' } : d));
  }, [delivered]);
  // The files attached to the message being written, per conversation. Each goes to
  // the hub as soon as it is attached; the message then names the ones that arrived.
  const [files, setFiles] = useState<Partial<Record<Conversation, PendingFile[]>>>({});
  const filesRef = useRef(files);
  filesRef.current = files;
  const aborts = useRef(new Map<string, () => void>());
  const fileCount = useRef(0);
  const updateFile = (conversation: Conversation, key: string, change: Partial<PendingFile>) =>
    setFiles((f) => ({ ...f, [conversation]: (f[conversation] ?? []).map((p) => (p.key === key ? { ...p, ...change } : p)) }));
  /** Attaches files to the message of `conversation`; says why some were not, or null. */
  const attachFiles = (conversation: Conversation, list: File[]): string | null => {
    const existing = filesRef.current[conversation] ?? [];
    const room = Math.max(0, MAX_FILES - existing.length);
    const taken = list.slice(0, room);
    const added: PendingFile[] = taken.map((file) => ({
      key: `file-${++fileCount.current}`,
      name: file.name || 'file',
      size: file.size,
      type: file.type || 'application/octet-stream',
      state: file.size > MAX_FILE_BYTES ? 'failed' : 'uploading',
      progress: 0,
      id: null,
      preview: null,
      error: file.size > MAX_FILE_BYTES ? t('Larger than {size}, so it cannot be attached.', { size: sizeText(MAX_FILE_BYTES) }) : null,
    }));
    filesRef.current = { ...filesRef.current, [conversation]: [...existing, ...added] };
    setFiles(filesRef.current);
    taken.forEach((file, i) => {
      const pending = added[i]!;
      if (pending.state === 'failed') return;
      const { done, abort } = uploadFile(file, (share) => updateFile(conversation, pending.key, { progress: share }));
      aborts.current.set(pending.key, abort);
      void makePreview(file).then((preview) => preview && updateFile(conversation, pending.key, { preview }));
      done
        .then(
          (upload) => updateFile(conversation, pending.key, { state: 'ready', id: upload.id, progress: 1 }),
          (failure: unknown) => {
            if (failure instanceof DOMException && failure.name === 'AbortError') return;
            updateFile(conversation, pending.key, { state: 'failed', error: uploadErrorText(failure) });
          },
        )
        .finally(() => aborts.current.delete(pending.key));
    });
    return list.length > room
      ? t('At most {max} files per message: one was not attached.|At most {max} files per message: {n} were not attached.', { n: list.length - room, max: MAX_FILES })
      : null;
  };
  // Files for a tile, from its menu or dropped on it (client.takeFiles): attached in that tile's chat, with
  // the request in the input unless something is written there already. The person sends it.
  const givenFiles = state.chatFiles;
  const [given, setGiven] = useState<{ conversation: Conversation; files: File[] } | null>(null);
  useEffect(() => {
    const taken = givenFiles && client.takeChatFiles();
    if (!taken) return;
    const { conversation, text } = taken;
    setDrafts((d) => ({ ...d, [conversation]: (d[conversation] ?? client.keptChatText(conversation) ?? '').trim() || text }));
    setGiven({ conversation, files: [...taken.files] });
    setDraftKey((k) => ({ conversation, n: k.n + 1 }));
  }, [givenFiles, client]);
  const removeFile = (conversation: Conversation, key: string) => {
    aborts.current.get(key)?.();
    aborts.current.delete(key);
    setFiles((f) => ({ ...f, [conversation]: (f[conversation] ?? []).filter((p) => p.key !== key) }));
  };
  const clearFiles = (conversation: Conversation, keys: readonly string[]) =>
    setFiles((f) => ({ ...f, [conversation]: (f[conversation] ?? []).filter((p) => !keys.includes(p.key)) }));
  const chat = state.chats[tab] ?? null;
  const active: AgentName | null = state.agents?.active ?? null;
  const activeAgent = active ? state.agents?.agents[active] : undefined;
  const now = Math.max(useNow(30_000), useNowUntil(deadlines(activeAgent)));
  const ready = activeAgent?.signedIn !== false && canRun(availability(activeAgent, now));
  const signedIn = Object.values(state.agents?.agents ?? {}).filter((agent) => agent.signedIn).length;

  // When the panel opens: the conversations, the agents as they are now, and the routines and the
  // rules, for the cards under the runs that proposed one (kept current from then on).
  useEffect(() => {
    void client.loadChats();
    void client.loadAgents();
    void client.loadRoutines();
    void client.loadFits();
  }, [client]);

  // Escape closes the chat when nothing lies over the page, and whenever the keyboard is in the chat,
  // also in an opened tile's sheet, which then stays (a dialog opened in the chat takes it first).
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

  // Whose chat this is, for a screen reader; the switch and the menu under it show it.
  const heading = tileChat?.title ?? (mode === 'builder' ? t('Builder') : t('Assistant'));
  const [knowsOpen, setKnowsOpen] = useState(false);
  const knows = tileChat ? t('What “{title}” knows', { title: heading }) : t('What your assistant knows');

  // Where the chat is the whole screen it closes, so that the board shows in the look.
  const tryLook = (name: string | null) => {
    client.tryLook(name);
    if (name !== null && window.matchMedia(CHAT_WHOLE_SCREEN).matches) onClose();
  };

  const choose = (next: ChatMode, focus = false) => {
    const remembered = lastAssistant.current;
    client.setChatTab(next === 'assistant' && tileChats.some((c) => c.conversation === remembered) ? remembered : next);
    if (focus) tabRefs.current[next]?.focus();
  };
  // Without the builder (an administrator switched it off) the assistant's tab is the only one.
  const conversations: readonly ChatMode[] = state.noBuilder ? CONVERSATIONS.filter((c) => c !== 'builder') : CONVERSATIONS;
  // A tab's marks stand for all of its conversations.
  const ofMode = (m: ChatMode): Conversation[] => (m === 'assistant' ? ['assistant', ...tileChats.map((c) => c.conversation)] : ['builder']);

  return (
    <aside id="chat-panel" className="chat-panel" aria-label={t('Chat')} data-conversation={tab} data-still={stands ? '' : undefined}>
      <header className="chat-head">
        {/* On a phone the chat is the whole screen: the way back, to what lies under it, is at its start. */}
        <button type="button" className="chat-back" aria-label={under ? t('Back to {board}', { board: under }) : t('Back to the board')} onClick={onClose}>
          <BackIcon size={16} />
        </button>
        <h2 className="sr-only">{heading}</h2>
        <div
          className="chat-tabs"
          role="tablist"
          aria-label={t('Conversations')}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
            event.preventDefault();
            const index = conversations.indexOf(mode);
            const next =
              event.key === 'Home'
                ? conversations[0]
                : event.key === 'End'
                  ? conversations[conversations.length - 1]
                  : conversations[(index + (event.key === 'ArrowRight' ? 1 : conversations.length - 1)) % conversations.length];
            if (next) choose(next, true);
          }}
        >
          {conversations.map((conversation) => {
            const { label, icon: Icon } = TABS[conversation];
            const selected = conversation === mode;
            const running = ofMode(conversation).some((c) => Boolean(state.chats[c]?.run));
            // Of the one that is open, the menu under it says where something is new.
            const unseen = !selected && ofMode(conversation).some((c) => (Boolean(state.chatUnseen[c]) || state.chatReports[c] !== undefined));
            return (
              <button
                key={conversation}
                ref={(el) => {
                  tabRefs.current[conversation] = el;
                }}
                type="button"
                role="tab"
                id={`chat-tab-${conversation}`}
                className="chat-tab"
                aria-selected={selected}
                aria-controls={`chat-view-${conversation}`}
                tabIndex={selected ? 0 : -1}
                data-conversation={conversation}
                onClick={() => choose(conversation)}
              >
                <Icon size={14} />
                <span>{label}</span>
                {running && (
                  <span className="chat-tab-running" title={t('Working')} aria-label={t('working')}>
                    <SpinnerIcon size={11} />
                  </span>
                )}
                {unseen && <span className="chat-tab-dot" aria-label={t('new')} />}
              </button>
            );
          })}
        </div>
        <div className="chat-head-actions">
          {/* What this assistant knows: the board's, or the tile's or folder's whose chat this is. */}
          {mode === 'assistant' && hasAssistantHere(board, state) && (
            <button type="button" className="icon-button" aria-label={knows} title={knows} aria-haspopup="dialog" onClick={() => setKnowsOpen(true)} data-testid="chat-knows">
              <TermsIcon size={15} />
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={t('New conversation')}
            title={tileChat ? TILE_TAB.fresh : TABS[mode].fresh}
            disabled={!chat}
            onClick={() => void client.newConversation(tab).catch(() => {})}
          >
            <PlusIcon size={15} />
          </button>
          <button type="button" className="icon-button chat-close" aria-label={t('Close the chat')} onClick={onClose}>
            <CloseIcon size={14} />
          </button>
        </div>
      </header>

      <div className="chat-scope">
        {mode === 'assistant' && <ChatScope board={board} state={state} client={client} tab={tab} tileChat={tileChat} />}
        {/* Who answers, for whoever has more than one AI to choose from. */}
        {active && signedIn > 1 && (
          <button type="button" className="chat-agent" onClick={onAgents} title={t('Your AI: connect, sign out, or choose who answers')}>
            {!ready && <span className="chat-agent-dot" aria-hidden="true" />}
            <span>{AGENT_SERVICES[active]}</span>
          </button>
        )}
      </div>

      <ConversationView
        key={tab}
        conversation={tab}
        tileTitle={tileChat?.title ?? null}
        chat={chat}
        builder={state.chats.builder}
        board={board}
        state={state}
        client={client}
        text={drafts[tab] ?? state.outbox[tab]?.text ?? client.keptChatText(tab) ?? ''}
        setText={(text) =>
          setDrafts((d) => {
            const current = d[tab] ?? state.outbox[tab]?.text ?? client.keptChatText(tab) ?? '';
            return { ...d, [tab]: typeof text === 'function' ? text(current) : text };
          })
        }
        files={files[tab] ?? []}
        onAttach={(list) => attachFiles(tab, list)}
        given={given?.conversation === tab ? given.files : null}
        onGiven={() => setGiven(null)}
        onRemoveFile={(key) => removeFile(tab, key)}
        onSentFiles={(keys) => clearFiles(tab, keys)}
        onAgents={onAgents}
        onInternet={onInternet}
        onTryLook={tryLook}
        onFirstSteps={onFirstSteps}
        tokens={tokens}
        draftKey={draftKey.conversation === tab ? draftKey.n : 0}
      />
      {knowsOpen && <KnowsDialog set={tileChat?.widget ?? null} client={client} onClose={() => setKnowsOpen(false)} />}
    </aside>
  );
}

/**
 * What the assistant's chat is about: the whole board, or a tile or folder that has a chat of its own. One
 * menu chooses among them, opens the chat of one more tile, and holds what a tile chat has besides: its
 * Telegram topic, and its removal, which asks first.
 */
function ChatScope({ board, state, client, tab, tileChat }: { board: BoardResponse; state: ClientState; client: BoardClient; tab: Conversation; tileChat: TileChat | null }) {
  const tileChats = state.tileChats ?? [];
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  // The question belongs to the tile chat it was asked for.
  useEffect(() => setAsking(false), [tab]);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const closeAndReturn = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  // The question takes the focus, and Keep gives it back to the menu's button.
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);
  const titleOf = (widget: string) => shownTitle(board.widgets[widget]?.manifest) || widget;
  // The board's own tiles and its folders in their order, a folder by its name: a tile in a folder
  // talks in the folder's chat, and a tile of someone else is not one.
  const have = new Set(tileChats.map((c) => c.widget));
  const addable: { widget: string; title: string }[] = [];
  for (const entry of tileChats.length < TILE_CHATS_MAX ? board.board.pinned : []) {
    const [key, title] = isFolder(entry) ? [entry.folder, folderName(entry, titleOf)] : [entry.widget, titleOf(entry.widget)];
    if (isFolder(entry) || (!parseWidgetRef(key) && board.widgets[key])) {
      if (!have.has(key) && !addable.some((a) => a.widget === key)) addable.push({ widget: key, title });
    }
  }
  const unseen = (conversation: Conversation) => tab !== conversation && (Boolean(state.chatUnseen[conversation]) || state.chatReports[conversation] !== undefined);
  const chat = (conversation: Conversation, label: string): MoreEntry => ({
    key: conversation,
    label,
    checked: tab === conversation,
    icon: state.chats[conversation]?.run ? (
      <span className="chat-tab-running" role="img" aria-label={t('working')}>
        <SpinnerIcon size={13} />
      </span>
    ) : tab === conversation ? (
      <CheckIcon size={13} />
    ) : (
      <span className="chat-scope-mark">{unseen(conversation) && <span className="chat-tab-dot" role="img" aria-label={t('new')} />}</span>
    ),
    onSelect: () => client.setChatTab(conversation),
  });
  const offBoard = (c: TileChat) => !hasPinnedWidget(board.board.pinned, c.widget) && !folderByKey(board.board.pinned, c.widget);
  const groups: MoreEntry[][] = [
    [chat('assistant', t('Whole board')), ...tileChats.map((c) => chat(c.conversation, offBoard(c) ? t('{title} (not on the board)', { title: c.title }) : c.title))],
    addable.map(({ widget, title }) => ({ key: `open:${widget}`, label: title, title: t('Open a chat for {title}', { title }), icon: <PlusIcon size={13} />, disabled: busy !== null, onSelect: () => void run(() => client.openTileChat(widget, title)) })),
    tileChat
      ? [
          ...(tileChat.telegramLink ? [{ key: 'telegram', label: t('Open its topic in Telegram'), icon: <ExternalIcon size={13} />, href: tileChat.telegramLink, external: true }] : []),
          { key: 'remove', label: t('Remove this tile chat'), icon: <TrashIcon size={13} />, disabled: busy !== null, onSelect: () => setAsking(true) },
        ]
      : [],
  ].filter((group) => group.length > 0);
  const shown = tileChat?.title ?? t('Whole board');
  // An empty board has nothing to choose from.
  if (tileChats.length === 0 && addable.length === 0) return null;
  return (
    <div className="chat-scope-choice">
      <button
        ref={button}
        type="button"
        className="chat-scope-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('Chat about: {title}', { title: shown })}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="chat-scope-name">{shown}</span>
        {tileChat && offBoard(tileChat) && <span className="chat-scope-gone" title={t('This tile is no longer on your board. Its chat stays; if the tile comes back, it goes on here.')}>{t('not on the board')}</span>}
        {(['assistant', ...tileChats.map((c) => c.conversation)] as Conversation[]).some(unseen) && <span className="chat-tab-dot" aria-hidden="true" />}
        <ChevronIcon size={12} />
      </button>
      {open && <MenuPopover ref={menu} label={t('Chat about')} className="chat-scope-menu" toggle=".chat-scope-button" groups={groups} onClose={close} onEscape={closeAndReturn} />}
      {tileChat && asking && (
        <div className="secret-confirm chat-tile-confirm" role="group" aria-label={t('Remove this tile chat?')}>
          <p>
            {tileChat.telegramLink
              ? t('Remove the chat of {title}? Its messages here and its waiting and running answers end, and your AI forgets it; its Telegram topic stays, marked as removed, for you to delete there if you like.', { title: tileChat.title })
              : t('Remove the chat of {title}? Its messages here and its waiting and running answers end, and your AI forgets it.', { title: tileChat.title })}{' '}
            {folderByKey(board.board.pinned, tileChat.widget)
              ? t('What it noted about you stays, and a new chat of this folder finds it.')
              : t('What it noted about you stays, and a new chat of this tile finds it.')}
          </p>
          <button type="button" className="button button-danger" disabled={busy !== null} onClick={() => void run(() => client.removeTileChat(tileChat.widget))}>
            {t('Remove')}
          </button>
          <button
            ref={keep}
            type="button"
            className="button"
            disabled={busy !== null}
            onClick={() => {
              setAsking(false);
              button.current?.focus();
            }}
          >
            {t('Keep')}
          </button>
        </div>
      )}
      {(error ?? state.chatAboutError) && (
        <p className="form-error" role="alert">
          {error ?? state.chatAboutError}
        </p>
      )}
    </div>
  );
}

interface ConversationProps {
  conversation: Conversation;
  /** The tile's title when this is the chat of a tile. */
  tileTitle: string | null;
  chat: ChatView | null;
  /** The builder's conversation, to see which suggestions were passed on already. */
  builder: ChatView | null;
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  text: string;
  /** Sets the draft, or changes it from what it is at that moment. */
  setText: (text: string | ((current: string) => string)) => void;
  /** The files attached to the draft, and what to do with them. */
  files: PendingFile[];
  onAttach: (list: File[]) => string | null;
  /** Files that came with the ask to open this chat (a tile's menu, a drop on a tile), until the view took them. */
  given: File[] | null;
  onGiven: () => void;
  onRemoveFile: (key: string) => void;
  onSentFiles: (keys: readonly string[]) => void;
  onAgents: () => void;
  onInternet?: () => void;
  /** Shows a look of the person's own on the board to try it, or the board's own again (null). */
  onTryLook: (name: string | null) => void;
  onFirstSteps?: () => void;
  tokens: ThemeTokens;
  /** Changes when text was put into the input from elsewhere: the input takes the focus. */
  draftKey: number;
}

function ConversationView({ conversation, tileTitle, chat, builder, board, state, client, text, setText, files, onAttach, given, onGiven, onRemoveFile, onSentFiles, onAgents, onInternet, onFirstSteps, onTryLook, tokens, draftKey }: ConversationProps) {
  const mode = conversationMode(conversation);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  // Whether files can be attached now, and why not, asked of the hub.
  const [uploadsWhy, setUploadsWhy] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const filesRef = useRef(files);
  filesRef.current = files;
  const uploading = files.some((f) => f.state === 'uploading');
  const failedFiles = files.some((f) => f.state === 'failed');
  const readyFiles = files.filter((f) => f.state === 'ready' && f.id);
  const atBottom = useRef(true);
  // Where the conversation stood when the page last put it there or heard of the person's scrolling.
  const stood = useRef<{ top: number; height: number; view: number } | null>(null);
  // What a run proposes for a project's setting stands under its answer: the list of projects carries it.
  const projectsLoaded = state.projects !== null;
  useEffect(() => {
    if (board.mode === 'server' && !projectsLoaded) void client.loadProjects();
  }, [board.mode, projectsLoaded, client]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A message that waits for the server, or for the workspace after a restart (reach.ts).
  const waitingFor = state.outbox[conversation]?.waiting ?? null;
  const agents = state.agents;
  const active: AgentName | null = agents?.active ?? null;
  const activeState = active ? agents?.agents[active] : undefined;
  const label = active ? AGENT_SERVICES[active] : t('your AI');
  const long = text.length > TEXT_MAX - 1000;
  const queued = chat ? state.chatQueued[mode] : 0;
  const named = active ? AGENT_SERVICES[active] : null;
  const online = board.workspace?.online ?? agents?.workspace.online ?? false;
  // A sleeping workspace is woken for a message, which waits for it meanwhile.
  const workspace = board.workspace ?? agents?.workspace;
  const reachable = online || canReach(workspace);
  // The message on its way waits for the workspace's wake: the hub holds it until the runner is there.
  const waitingForWake = state.outbox[conversation]?.waiting === null && isWaking(workspace);
  // Paused, or the time the user chose is up; a pause or a limit ends by itself.
  const now = Math.max(useNow(30_000), useNowUntil(deadlines(activeState)));
  const available = availability(activeState, now);
  // A check of one of the agents is going: the user's runs wait for it.
  const checkingAgent = agents ? (AGENT_NAMES.find((name) => agents.agents[name]?.separation?.checking) ?? null) : null;
  const [resuming, setResuming] = useState(false);

  // The login ended when the runner says so, or when the last word in the chat about it was
  // "sign in again".
  const lastLoginNotice = chat?.messages.filter((m) => m.notice === 'auth' || m.notice === 'signed-in').at(-1);
  const expiredByNotice = lastLoginNotice?.notice === 'auth';
  // A sign-in that ended well here a moment ago, before the runner's report says so.
  const fresh = state.justSignedIn;
  const freshNow = useNowUntil(fresh ? [fresh.at + GETTING_READY_MS] : []);
  const freshState = fresh ? agents?.agents[fresh.agent] : undefined;
  const gettingReady =
    fresh !== null &&
    freshNow < fresh.at + GETTING_READY_MS &&
    (active === null || active === fresh.agent) &&
    !(freshState?.installed === true && freshState.signedIn !== false);
  // The board is on the hub: no workspace, so nothing to be offline.
  const noWorkspace = state.workspaceMode === 'hub';
  let status: ChatStatus = 'ready';
  if (noWorkspace) status = 'no-workspace';
  else if (!chat || !agents) status = 'loading';
  else if (!reachable) status = 'offline';
  else if (gettingReady) status = 'getting-ready';
  else if (!active || !activeState?.installed) status = 'no-agent';
  else if (available.kind === 'paused') status = 'paused';
  else if (available.kind === 'time-up') status = 'time-up';
  else if (activeState.signedIn === false || expiredByNotice) status = 'expired';
  // A login the runner still reports as fine may only have looked expired to the chat: let the
  // user try; the hub refuses when the runner knows better.
  const blocked =
    status === 'loading' ||
    status === 'no-workspace' ||
    status === 'offline' ||
    status === 'getting-ready' ||
    status === 'no-agent' ||
    status === 'paused' ||
    status === 'time-up' ||
    (status === 'expired' && activeState?.signedIn === false);

  // The cursor in the field: at once, or, the first time, when the field takes text once the chat has
  // loaded. Then only on a desk (a phone's keyboard would come up over what the person reads), and only
  // while they have not gone elsewhere: no press outside the chat, no Tab, the focus where it was.
  const awaitsFocus = useRef<Element | null | undefined>(undefined);
  useEffect(() => {
    if (!blocked) {
      inputRef.current?.focus();
      return;
    }
    if (window.matchMedia(CHAT_WHOLE_SCREEN).matches || window.matchMedia('(pointer: coarse)').matches) return;
    awaitsFocus.current = document.activeElement;
    const gone = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Tab' : !(event.target instanceof Element && event.target.closest('#chat-panel'))) awaitsFocus.current = undefined;
    };
    document.addEventListener('pointerdown', gone, true);
    document.addEventListener('keydown', gone, true);
    return () => {
      awaitsFocus.current = undefined;
      document.removeEventListener('pointerdown', gone, true);
      document.removeEventListener('keydown', gone, true);
    };
    // Once, as the conversation is drawn: `blocked` as it is then.
  }, []);
  useEffect(() => {
    if (awaitsFocus.current === undefined || status === 'loading') return;
    const before = awaitsFocus.current;
    awaitsFocus.current = undefined;
    const active = document.activeElement;
    if (!blocked && (active === before || active === null || active === document.body)) inputRef.current?.focus();
  }, [status, blocked]);

  // Text put in from elsewhere: the focus at its end, and the input as tall as it needs, once the
  // input takes the focus (it waits while the chat is loading).
  const draftToFocus = useRef(0);
  useEffect(() => {
    if (draftKey) draftToFocus.current = draftKey;
  }, [draftKey]);
  useEffect(() => {
    const input = inputRef.current;
    if (!draftToFocus.current || blocked || !input) return;
    draftToFocus.current = 0;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    fitInput(input);
  }, [draftKey, blocked]);

  // Whether files can be attached now: asked when the view opens, and again
  // when the workspace comes or goes.
  useEffect(() => {
    let current = true;
    void client.uploads().then(
      (answer) => current && setUploadsWhy(answer.available ? null : unavailableText(answer.reason)),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [client, online]);

  // Files that came with the ask to open this chat: attached once it is known whether files can be.
  const givenTaken = useRef<File[] | null>(null);
  useEffect(() => {
    if (!given || givenTaken.current === given) return;
    givenTaken.current = given;
    onGiven();
    void client.uploads().then(
      ({ available, reason }) => {
        const why = noWorkspace ? t('No AI yet') : available ? null : unavailableText(reason);
        setAttachError(why ?? onAttach(given));
      },
      (failure: unknown) => setAttachError(errorSentence(failure)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for the files given
  }, [given]);

  const attach = (list: File[]) => {
    if (list.length === 0) return;
    if (noWorkspace || uploadsWhy) {
      setAttachError(noWorkspace ? t('No AI yet') : uploadsWhy);
      return;
    }
    setAttachError(onAttach(list));
  };

  // Follow the conversation while the user is at its end. The browser tells of a scroll only with the
  // next frame: one that stands higher than it was left has been scrolled up just now, and stays. What
  // it lost in height, or its view gained, moves it up too without anyone scrolling.
  const follow = useCallback(() => {
    const log = logRef.current;
    if (!log || !atBottom.current) return;
    const was = stood.current;
    if (was) {
      const byItself = Math.max(0, was.height - log.scrollHeight) + Math.max(0, log.clientHeight - was.view);
      if (was.top - log.scrollTop - byItself >= AT_END) {
        atBottom.current = false;
        return;
      }
    }
    log.scrollTop = log.scrollHeight;
    stood.current = { top: log.scrollTop, height: log.scrollHeight, view: log.clientHeight };
  }, []);
  const run = chat?.run ?? null;
  useLayoutEffect(() => {
    follow();
  }, [follow, chat?.messages.length, run?.text, run?.activity.length, run?.id]);
  // What comes after the message that brought it (a routine's card, a proposal, the offers with their
  // previews) grows the conversation later: while the person is at its end, the end follows, so that the
  // new card stands whole above the composer, its buttons included. Scrolled up, nothing moves.
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const sizes = new ResizeObserver(follow);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(log);
      for (const child of log.children) sizes.observe(child);
    };
    const added = new MutationObserver(() => {
      watch();
      follow();
    });
    watch();
    added.observe(log, { childList: true });
    return () => {
      sizes.disconnect();
      added.disconnect();
    };
  }, [follow]);

  // What the input holds right now, and the message that is on its way to the hub. The user may go
  // on typing while a message is on its way: what they write then is theirs and never cleared, and
  // a different message sent then goes right after the one before it, in order.
  const textRef = useRef(text);
  textRef.current = text;
  const onItsWay = useRef<string | null>(null);
  const sendAfter = useRef(false);
  const sendRef = useRef<() => Promise<void>>(async () => {});

  /** Sends what the field holds: the message as the hub has it, or null when it did not go. */
  const post = async (): Promise<ChatMessage | null> => {
    const message = textRef.current.trim();
    // A message may be files only; it waits until every file has arrived.
    const attached = filesRef.current.filter((f) => f.state === 'ready' && f.id);
    if ((!message && attached.length === 0) || blocked) return null;
    if (filesRef.current.some((f) => f.state !== 'ready')) return null;
    const signature = `${message}\n${attached.map((f) => f.id).join(',')}`;
    if (onItsWay.current !== null) {
      // Enter again for the same message does nothing; a new one waits for this one.
      if (signature !== onItsWay.current) sendAfter.current = true;
      return null;
    }
    onItsWay.current = signature;
    setSending(true);
    setError(null);
    let sent: ChatMessage | null = null;
    try {
      sent = await client.sendMessage(message, conversation, attached.map((f) => ({ id: f.id!, preview: f.preview })), voice.mark());
      // The files went with it.
      onSentFiles(attached.map((f) => f.key));
      // Only what was sent leaves the input.
      const cleared = textRef.current.trim() === message;
      setText((current) => (current.trim() === message ? '' : current));
      if (cleared) voice.wrote('');
      atBottom.current = true;
      if (cleared && inputRef.current) inputRef.current.style.height = '';
    } catch (failure) {
      // A message that waits for the server says so in one line of its own, below.
      if (!(failure instanceof UnreachableError)) setError(sendErrorText(failure, named));
    } finally {
      onItsWay.current = null;
      setSending(false);
      // Whoever speaks needs no keyboard, which would come up on a phone.
      if (!voice.isOn) inputRef.current?.focus();
    }
    const next = sendAfter.current;
    sendAfter.current = false;
    // After a message that did not go through, the next one waits for the user: the chat says why,
    // and a message that waits for the server must not be replaced by it.
    if (sent && next) void sendRef.current();
    return sent;
  };
  const voice = useVoice({
    offered: state.mailOptions?.voice === true,
    // Whoever has something built says more, and thinks in between.
    sendsAfter: mode === 'builder' ? 3000 : 1500,
    chat,
    text,
    client,
    write: (words) => setText((current) => `${current.trimEnd()} ${words}`.trimStart().slice(0, TEXT_MAX)),
    post,
    trouble: setError,
  });
  const send = async () => {
    if (voice.isOn) voice.send();
    else await post();
  };
  sendRef.current = send;
  // What is spoken makes the field grow as what is typed does.
  useLayoutEffect(() => {
    if (voice.isOn && inputRef.current) fitInput(inputRef.current);
  }, [text, voice.isOn]);

  const signInAgain = () => {
    if (active) void client.startLogin(active);
  };

  const resume = async () => {
    if (!active) return;
    setResuming(true);
    setError(null);
    try {
      await client.resumeAgent(active);
    } catch (failure) {
      setError(sendErrorText(failure, named));
    } finally {
      setResuming(false);
    }
  };

  const passOn = async (request: string) => {
    setError(null);
    try {
      await client.sendSuggestion(request);
    } catch (failure) {
      setError(sendErrorText(failure, named));
    }
  };

  // The queue keeps the order of the messages: the user's last `queued` ones are waiting.
  const waiting = new Set(
    chat && chat.queued > 0
      ? chat.messages
          .filter((m) => m.role === 'user' && m.run !== run?.id)
          .slice(-chat.queued)
          .map((m) => m.id)
      : [],
  );
  const passedOn = new Set(
    (builder?.messages ?? []).filter((m) => m.role === 'user' && m.text.startsWith(`${SUGGESTION_PREFIX}\n\n`)).map((m) => m.text.slice(SUGGESTION_PREFIX.length + 2)),
  );
  // The routines each run proposed or changed, shown once, under that run's last message.
  const proposals = new Map<string, Routine[]>();
  for (const routine of state.routines?.routines ?? []) {
    if (routine.proposedRun) proposals.set(routine.proposedRun, [...(proposals.get(routine.proposedRun) ?? []), routine]);
  }
  // The routines a run proposed another time or text for, which go on as they are until the person says yes.
  const routineChanges = new Map<string, Routine[]>();
  for (const routine of state.routines?.routines ?? []) {
    if (routine.change?.run) routineChanges.set(routine.change.run, [...(routineChanges.get(routine.change.run) ?? []), routine]);
  }
  // The rules a run proposed, in the same way.
  const fitProposals = new Map<string, FitRuleInfo[]>();
  for (const rule of state.fits?.rules ?? []) {
    if (rule.proposedRun) fitProposals.set(rule.proposedRun, [...(fitProposals.get(rule.proposedRun) ?? []), rule]);
  }
  // And the questions to other people it prepared.
  const preparedAsks = new Map<string, PreparedAsk[]>();
  for (const one of state.asks?.prepared ?? []) preparedAsks.set(one.run, [one, ...(preparedAsks.get(one.run) ?? [])]);
  // The last notice of a run the agent could not do carries what to do, as long as that still applies.
  const lastUnavailable = chat?.messages.filter((m) => m.notice === 'unavailable').at(-1)?.id ?? null;
  // A run that did not start because its agent cannot be as strict as the level of internet asked:
  // the runner's sentence says what to do, and the button opens the settings.
  // Known by its code, never by its words.
  const lastInternet = chat?.messages.filter((m) => m.notice === 'unavailable' && m.textSaid?.code.startsWith('internet.impossible.')).at(-1)?.id ?? null;
  const internetAction = onInternet ? { label: t('Internet settings'), run: onInternet } : null;
  const unavailableAction =
    available.kind === 'paused'
      ? { label: t('Resume'), run: () => void resume() }
      : available.kind === 'time-up' || available.kind === 'ended' || available.kind === 'signed-out'
        ? { label: t('Sign in again'), run: signInAgain }
        : null;
  // After a takeover, routines wait for the user's own choice. The last
  // notice that another agent took over offers it, while it still applies.
  const lastTakeover = chat?.messages.filter((m) => m.notice === 'agent').at(-1)?.id ?? null;
  const tookOver = state.agents?.activeChosenBy === 'takeover' ? state.agents.active : null;
  const takeoverActions = tookOver
    ? [
        { label: t('Choose {agent}', { agent: AGENT_SERVICES[tookOver] }), run: () => void client.setActiveAgent(tookOver).catch(() => {}) },
        { label: t('Another AI…'), run: onAgents },
      ]
    : null;
  // What a run proposes for a project's setting, under the answer of the run that proposed it.
  const settingProposals = new Map<string, ProjectSettingProposal[]>();
  for (const project of state.projects?.projects ?? []) {
    for (const p of project.settings.proposals) if (p.run) settingProposals.set(p.run, [...(settingProposals.get(p.run) ?? []), p]);
  }
  // A builder's requests to start a job, under the answer of the run that asked.
  const requests = new Map<string, JobRequest[]>();
  for (const request of state.jobs?.requests ?? []) requests.set(request.run, [...(requests.get(request.run) ?? []), request]);
  const lastOfRun = new Map<string, string>();
  for (const message of chat?.messages ?? []) if (message.run && message.role !== 'user') lastOfRun.set(message.run, message.id);
  // Offer cards: the request that started each run, and the
  // latest answer with cards, whose previews alone are live.
  const requestOf = new Map<string, string>();
  for (const message of chat?.messages ?? []) if (message.run && message.role === 'user' && !requestOf.has(message.run)) requestOf.set(message.run, message.text);
  const lastOffers = chat?.messages.filter((m) => m.offers && m.offers.length > 0).at(-1)?.id ?? null;
  // A tile's copy for others: the latest answer that made one has its path, and the latest that
  // changed a tile in the gallery has the hint.
  const lastCopy = new Map<string, string>();
  const lastChange = new Map<string, string>();
  // A look of the person's own has its card under the latest answer that made or changed it.
  const lastLook = new Map<string, string>();
  for (const message of chat?.messages ?? []) {
    if (message.role !== 'agent') continue;
    for (const name of message.prepared ?? []) lastCopy.set(name, message.id);
    for (const name of message.changedOffered ?? []) lastChange.set(name, message.id);
    for (const name of message.looks ?? []) lastLook.set(name, message.id);
  }
  // The latest answer that asks for a key has its field.
  const lastKey = new Map<string, string>();
  for (const message of chat?.messages ?? []) if (message.role === 'agent') for (const key of message.keys ?? []) lastKey.set(key, message.id);
  // The agent's next steps stand under the newest answer only, while nothing newer was said there
  // (a notice is not said) and no message is on its way or running.
  const newest = chat?.messages.filter((m) => m.role !== 'notice').at(-1);
  const nextUnder = newest?.role === 'agent' && newest.next && newest.next.length > 0 && !run && !state.outbox[conversation] ? newest.id : null;
  // So does the offer of a new conversation once the builder's has grown long, until one began.
  const beganAnew = newest !== undefined && (chat?.messages.slice(chat.messages.indexOf(newest)).some((m) => m.notice === 'conversation') ?? false);
  const longUnder = newest?.role === 'agent' && newest.long && !beganAnew && !run && !state.outbox[conversation] ? newest.id : null;
  const beginAnew = async () => {
    setError(null);
    try {
      await client.newConversation(conversation);
      inputRef.current?.focus();
    } catch (failure) {
      setError(errorSentence(failure));
    }
  };
  const sendNext = async (text: string) => {
    setError(null);
    try {
      await client.sendMessage(text, conversation);
      atBottom.current = true;
    } catch (failure) {
      if (!(failure instanceof UnreachableError)) setError(sendErrorText(failure, named));
    }
  };
  const titleOf = (name: string) => shownTitle(board.widgets[name]?.manifest) ?? name;
  // A request of the person's that failed, while nothing was answered since: it can go again as it was,
  // also to another AI that is signed in.
  const messages = chat?.messages ?? NO_MESSAGES;
  const answeredAt = messages.findLastIndex((m) => m.role === 'agent' || m.notice === 'conversation');
  const failedRequests = new Map<string, ChatMessage>();
  for (const message of messages.slice(answeredAt + 1)) {
    if (!message.run || message.routine || (message.notice !== 'failed' && message.notice !== 'unavailable' && message.notice !== 'auth')) continue;
    const request = messages.find((m) => m.role === 'user' && m.run === message.run);
    if (!request) continue;
    // Sent again already: the newer one says how it went.
    if (messages.slice(messages.indexOf(request) + 1).some((m) => m.role === 'user' && m.text === request.text)) continue;
    failedRequests.set(message.id, request);
  }
  const others = AGENT_NAMES.filter((name) => {
    const other = agents?.agents[name];
    return name !== active && other?.installed === true && other.signedIn === true && canRun(availability(other, now));
  });
  const [resending, setResending] = useState(false);
  const sendAgain = async (request: ChatMessage, to: AgentName | null) => {
    setError(null);
    setResending(true);
    try {
      if (to) await client.setActiveAgent(to);
      if (request.attachments && request.attachments.length > 0) {
        // The hub hands a file over once: the text comes back, the files are the person's to attach again.
        setText(request.text);
        setError(t('The files went with the first try. Attach them again, then send.'));
        inputRef.current?.focus();
        return;
      }
      await client.sendMessage(request.text, conversation);
      atBottom.current = true;
      // The button that was pressed goes with the failure it stood under.
      inputRef.current?.focus();
    } catch (failure) {
      if (!(failure instanceof UnreachableError)) setError(sendErrorText(failure, to ? AGENT_SERVICES[to] : named));
    } finally {
      setResending(false);
    }
  };
  /** Under a failed request: once more, and with the other AI (several: chosen where they are listed). */
  const againFor = (message: ChatMessage): SendAgain | null => {
    const request = failedRequests.get(message.id);
    const other = others[0];
    if (!request || !reachable || noWorkspace) return null;
    const again = !blocked && status !== 'expired' ? () => void sendAgain(request, null) : null;
    const elsewhere = other ? (others.length > 1 ? onAgents : () => void sendAgain(request, other)) : null;
    if (!again && !elsewhere) return null;
    return { again, elsewhere, elsewhereName: others.length === 1 && other ? AGENT_SERVICES[other] : null, changed: mode === 'builder', busy: resending };
  };

  // First requests for an empty conversation: into the input, as they are; nothing is sent by itself.
  const suggests = (requests: readonly string[]) =>
    (status === 'ready' || status === 'getting-ready') && (
      <div className="chat-suggests" role="group" aria-label={t('Suggestions: put one into your message')}>
        {requests.map((words) => (
          <button
            key={words}
            type="button"
            className="chat-suggest"
            onClick={() => {
              setText(words);
              setError(null);
              inputRef.current?.focus();
            }}
          >
            {words}
          </button>
        ))}
      </div>
    );

  return (
    <div
      className="chat-view"
      id={`chat-view-${mode}`}
      role="tabpanel"
      aria-labelledby={`chat-tab-${mode}`}
      data-dropping={dropping ? '' : undefined}
      // Files dropped anywhere on the conversation are attached to the message.
      onDragOver={(event) => {
        if (blocked || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        if (blocked || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDropping(false);
        attach([...event.dataTransfer.files]);
      }}
    >
      {dropping && (
        <div className="chat-drop" aria-hidden="true">
          <PaperclipIcon size={18} />
          <span>{t('Drop to attach to your message')}</span>
        </div>
      )}
      <ChatTopics logRef={logRef} messages={chat?.messages ?? NO_MESSAGES} atBottom={atBottom} onNewest={() => inputRef.current?.focus()} show={state.chatShow?.conversation === conversation ? state.chatShow.message : null} onShown={() => client.answerShown()}>
        <div
          className="chat-log"
          ref={logRef}
          role="log"
          aria-live="polite"
          aria-label={
            tileTitle !== null
              ? t('Chat of the tile {title}', { title: tileTitle })
              : mode === 'assistant'
                ? t('Conversation with the assistant')
                : t('Conversation with the builder')
          }
          onScroll={(event) => {
            const el = event.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END;
            stood.current = { top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight };
          }}
        >
          {!chat ? (
            state.chatError ? <p className="chat-empty">{state.chatError}</p> : <LoadingRows />
          ) : chat.messages.length === 0 && !run ? (
            tileTitle !== null ? (
              <div className="chat-empty">
                <p className="chat-empty-title">{t('Ask about {title}', { title: tileTitle })}</p>
              </div>
            ) : mode === 'assistant' ? (
              <div className="chat-empty">
                {noWorkspace ? (
                  <>
                    <p className="chat-empty-title">{t('What the assistant does')}</p>
                    <p>{t('It answers questions about your tiles and your day, and changes what is in them.')}</p>
                  </>
                ) : state.noBuilder ? (
                  <>
                    <p className="chat-empty-title">{t('Ask about your day')}</p>
                    <p data-testid="no-builder">{noBuilderSentence()}</p>
                  </>
                ) : (
                  <>
                    <p className="chat-empty-title">{t('Ask about your day')}</p>
                    {suggests([t('What is on my list today?'), t('Put the weather into Today until tonight')])}
                  </>
                )}
              </div>
            ) : (
              <div className="chat-empty">
                {noWorkspace ? (
                  <>
                    <p className="chat-empty-title">{t('What the builder does')}</p>
                    <p>{t('It builds and changes your tiles and how your board looks.')}</p>
                  </>
                ) : (
                  <>
                    <p className="chat-empty-title">{t('Ask the builder for something')}</p>
                    {suggests([t('Show the weather where I live'), t('A list of things to do this week'), t('Make the colours warmer')])}
                  </>
                )}
                {/* The way to the gallery from the empty builder chat. */}
                <p className="chat-empty-gallery">
                  <a href="/gallery" onClick={linkTo('/gallery')}>
                    {t('Open the gallery')}
                  </a>
                </p>
              </div>
            )
          ) : (
            chat.messages.map((message) => {
              const last = message.run !== null && lastOfRun.get(message.run) === message.id;
              const proposed = last && message.run ? proposals.get(message.run) : undefined;
              const changing = last && message.run ? routineChanges.get(message.run) : undefined;
              const fits = last && message.run ? fitProposals.get(message.run) : undefined;
              const looks = message.role === 'agent' ? board.looks?.filter(({ name }) => lastLook.get(name) === message.id) : undefined;
              const questions = last && message.run ? preparedAsks.get(message.run) : undefined;
              const asked = last && message.run ? requests.get(message.run) : undefined;
              const suggested = last && message.run ? settingProposals.get(message.run) : undefined;
              return (
                <Fragment key={message.id}>
                  <Message
                    message={message}
                    onSuggest={(suggestion) => {
                      // Into the input, as it is; nothing is sent by itself.
                      setText(suggestion);
                      setError(null);
                      inputRef.current?.focus();
                    }}
                    waiting={waiting.has(message.id)}
                    onSignIn={active ? signInAgain : undefined}
                    unavailableAction={message.id === lastInternet ? internetAction : message.id === lastUnavailable ? unavailableAction : null}
                    takeoverActions={message.id === lastTakeover ? takeoverActions : null}
                    sendAgain={againFor(message)}
                    passedOn={message.suggestion ? passedOn.has(message.suggestion.request) : false}
                    onPassOn={message.suggestion && mode === 'assistant' && !state.noBuilder ? () => void passOn(message.suggestion!.request) : undefined}
                  />
                  {message.role === 'agent' && message.run && message.contents && message.contents.length > 0 && (
                    <ContentsChanged run={message.run} contents={message.contents} client={client} state={state} online={reachable} />
                  )}
                  {message.role === 'agent' && message.run && message.proposed && message.proposed.length > 0 && <ProposedChanges run={message.run} proposed={message.proposed} client={client} state={state} />}
                  {proposed && (
                    <div className="chat-proposals" data-run={message.run}>
                      {proposed.map((routine) => (
                        <RoutineProposal key={routine.id} routine={routine} client={client} titleOf={titleOf} place="chat" />
                      ))}
                    </div>
                  )}
                  {changing && (
                    <div className="chat-proposals" data-run={message.run}>
                      {changing.map((routine) => (
                        <RoutineChangeCard key={routine.id} routine={routine} client={client} />
                      ))}
                    </div>
                  )}
                  {message.role === 'agent' && message.run && message.settings && (
                    <div className="chat-proposals" data-run={message.run}>
                      <AskedSettingsCard run={message.run} client={client} state={state} />
                    </div>
                  )}
                  {message.role === 'agent' && message.keys && message.keys.length > 0 && (
                    <div className="chat-proposals" data-run={message.run}>
                      {message.keys.map((key) => (
                        <AskedKey key={key} name={key} at={message.at} newest={lastKey.get(key) === message.id} client={client} state={state} titleOf={titleOf} />
                      ))}
                    </div>
                  )}
                  {message.role === 'agent' && message.pages && message.pages.length > 0 && <AskedPages pages={message.pages} state={state} />}
                  {fits && (
                    <div className="chat-proposals" data-run={message.run}>
                      {fits.map((info) => (
                        <FitProposal key={info.id} info={info} state={state} client={client} />
                      ))}
                    </div>
                  )}
                  {questions && (
                    <div className="chat-proposals" data-run={message.run}>
                      {questions.map((prepared) => (
                        <PreparedAskCard key={prepared.id} prepared={prepared} client={client} />
                      ))}
                    </div>
                  )}
                  {asked && (
                    <div className="chat-proposals" data-run={message.run}>
                      {asked.map((request) => (
                        <JobRequestCard key={request.id} request={request} client={client} widgetTitle={titleOf(request.widget)} />
                      ))}
                    </div>
                  )}
                  {suggested && (
                    <div className="chat-proposals" data-run={message.run}>
                      {suggested.map((proposal) => (
                        <SettingProposalCard key={proposal.id} proposal={proposal} client={client} place="chat" />
                      ))}
                    </div>
                  )}
                  {message.offers && message.offers.length > 0 && message.role === 'agent' && !state.noBuilder && (
                    <OfferCards
                      run={message.run ?? message.id}
                      offers={message.offers}
                      original={message.run ? (requestOf.get(message.run) ?? null) : null}
                      client={client}
                      tokens={tokens}
                      live={message.id === lastOffers}
                      libraryStamp={state.libraryStamp}
                    />
                  )}
                  {message.role === 'agent' && message.playbooks && message.playbooks.length > 0 && <PlaybooksChanged names={message.playbooks} titleOf={titleOf} client={client} />}
                  {looks && looks.length > 0 && (
                    <div className="chat-proposals" data-run={message.run}>
                      {looks.map((look) => (
                        <ChatLook key={look.name} look={look} theme={board.theme} trying={state.tryingLook === look.name} onTry={onTryLook} />
                      ))}
                    </div>
                  )}
                  {message.role === 'agent' && !state.noBuilder && (message.prepared ?? []).map((name) => (
                    <ChatCopy key={name} name={name} title={titleOf(name)} client={client} state={state} tokens={tokens} latest={lastCopy.get(name) === message.id} />
                  ))}
                  {message.role === 'agent' && ((!state.noBuilder && (message.changedOffered ?? []).some((name) => lastChange.get(name) === message.id)) || message.id === nextUnder || message.id === longUnder) && (
                    // The next steps: the page's own first, then the agent's suggestions, one look; last, a new conversation.
                    <div className="chat-next" role="group" aria-label={t('Next steps')} data-run={message.run}>
                      {!state.noBuilder &&
                        (message.changedOffered ?? [])
                          .filter((name) => lastChange.get(name) === message.id)
                          .map((name) => <ChangedHint key={name} name={name} title={titleOf(name)} at={message.at} client={client} state={state} />)}
                      {message.id === nextUnder &&
                        message.next?.map((text) => (
                          // Exactly this text goes as the person's message: shown as text, never as markup.
                          <button key={text} type="button" className="chat-suggest" data-testid="next-step" disabled={blocked} onClick={() => void sendNext(text)}>
                            {text}
                          </button>
                        ))}
                      {message.id === longUnder && (
                        <div className="chat-next-hint" data-testid="long-hint">
                          <p className="chat-next-note">{t('This conversation has grown long, so each step takes the builder longer. A new one starts fresh; earlier messages stay here.')}</p>
                          <button type="button" className="chat-suggest" onClick={() => void beginAnew()}>
                            <PlusIcon size={13} /> {t('New conversation')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </Fragment>
              );
            })
          )}

          {run && (
            <div className="chat-msg chat-live" data-role="agent" data-run={run.id}>
              {run.routine && <RoutineLabel title={run.routine.title} />}
              {run.text ? (
                <div className="chat-bubble">
                  <Markdown text={run.text} writing />
                </div>
              ) : null}
              <p className="chat-working">
                <SpinnerIcon size={12} />
                <span>
                  {chat?.stopping === run.id
                    ? t('Stopping…')
                    : run.activity.length > 0
                      ? t('Working…')
                      : run.routine
                        ? t('The routine “{title}” is starting…', { title: run.routine.title })
                        : t('{agent} is starting…', { agent: runAgentLabel(run.agent) })}
                </span>
              </p>
              {/* Its steps, with the files they read and change, for whoever wants them. */}
              {run.activity.length > 0 && (
                <details className="quiet-details">
                  <summary>{t('Details')}</summary>
                  <ul className="chat-activity" aria-label={t('What your AI is doing')}>
                    {run.activity.map((line, index) => {
                      const current = index === run.activity.length - 1;
                      return (
                        <li key={`${index}:${line}`} data-current={current ? '' : undefined}>
                          {current ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
                          {/* The runner's line in the page's language, by its code. */}
                          <span>{saidText(line, run.activitySaid?.[index])}</span>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}
              {requests.get(run.id) && (
                <div className="chat-proposals" data-run={run.id}>
                  {requests.get(run.id)!.map((request) => (
                    <JobRequestCard key={request.id} request={request} client={client} widgetTitle={titleOf(request.widget)} />
                  ))}
                </div>
              )}
              <button
                type="button"
                className="button button-small chat-stop"
                disabled={chat?.stopping === run.id}
                onClick={() => void client.cancelRun(run.id, conversation).catch((failure: unknown) => setError(sendErrorText(failure, label)))}
              >
                <StopIcon size={11} />
                {chat?.stopping === run.id ? t('Stopping…') : t('Stop')}
              </button>
            </div>
          )}
        </div>
      </ChatTopics>

      <footer className="chat-foot">
        {status === 'no-workspace' && (
          <div className="chat-state" role="status" data-testid="chat-no-workspace">
            <PlugIcon size={13} />
            <p>{t("The chat works with your own AI, and you haven't connected one yet.")}</p>
            {onFirstSteps && (
              <button type="button" className="button button-small button-primary" onClick={onFirstSteps}>
                {t('Connect your AI')}
              </button>
            )}
          </div>
        )}
        {status === 'offline' && (
          <div className="chat-state" role="status">
            <PlugIcon size={13} />
            <p>{neverConnected(state) ?? t('Your AI is offline. You can send messages once it is back.')}</p>
          </div>
        )}
        {status === 'no-agent' && (
          <div className="chat-state" role="status">
            <AgentIcon size={14} />
            <p>{t("The chat works with your own AI, and you haven't connected one yet.")}</p>
            <button type="button" className="button button-small button-primary" onClick={onAgents}>
              {t('Connect your AI')}
            </button>
          </div>
        )}
        {checkingAgent && (
          // A check is going, and a run would interrupt it; messages wait meanwhile.
          <div className="chat-state" data-tone="calm" role="status" data-testid="chat-checking">
            <SpinnerIcon size={13} />
            <p>{t('{agent} is being checked. Messages you send now wait until the check is done, usually a minute or two.', { agent: AGENT_SERVICES[checkingAgent] })}</p>
          </div>
        )}
        {status === 'paused' && available.kind === 'paused' && (
          <div className="chat-state" data-tone="calm" role="status" data-testid="chat-paused">
            <ClockIcon size={14} />
            <p>
              {available.until === null
                ? t('{agent} is paused until you resume it. The chat and routines wait; refresh scripts keep running.', { agent: label })
                : t('{agent} is paused until {until}. The chat and routines wait; refresh scripts keep running.', { agent: label, until: untilText(available.until, now) })}
            </p>
            <button type="button" className="button button-small button-primary" disabled={resuming} onClick={() => void resume()}>
              {resuming && <SpinnerIcon size={12} />}
              {t('Resume')}
            </button>
          </div>
        )}
        {status === 'time-up' && available.kind === 'time-up' && (
          <div className="chat-state" data-tone="calm" role="status" data-testid="chat-time-up">
            <KeyIcon size={14} />
            <p>{t('The time you chose for {agent} was up {when}, so it is being signed out. Sign in again to go on.', { agent: label, when: atText(available.at, now) })}</p>
            <button type="button" className="button button-small button-primary" disabled={state.login !== null} onClick={signInAgain}>
              {t('Sign in again')}
            </button>
          </div>
        )}
        {status === 'expired' && (
          // Signed out because the time the user chose was up is no failure; an expired login is.
          <div className="chat-state" data-tone={available.kind === 'ended' ? 'calm' : 'danger'} role="status" data-testid="chat-signed-out">
            <KeyIcon size={14} />
            <p>
              {available.kind === 'ended'
                ? t('{agent} was signed out {when}, when the time you chose was up.', { agent: label, when: atText(available.at, now) })
                : t('Your sign-in to {agent} has expired.', { agent: label })}
            </p>
            <button type="button" className="button button-small button-primary" disabled={state.login !== null} onClick={signInAgain}>
              {t('Sign in again')}
            </button>
          </div>
        )}
        <CommandSuggestions
          text={text}
          onPick={(command) => {
            const takes = command === '/model' || command === '/effort';
            setText(takes ? `${command} ` : command);
            inputRef.current?.focus();
          }}
        />
        {files.length > 0 && (
          <ul className="chat-files" aria-label={t('Files attached to the message')}>
            {files.map((file) => (
              <li key={file.key} className="chat-file" data-state={file.state}>
                {file.preview ? <img className="chat-file-preview" src={file.preview} alt="" /> : <FileIcon size={14} />}
                <span className="chat-file-text">
                  <span className="chat-file-name" title={file.name}>
                    {file.name}
                  </span>
                  <span className="chat-file-size">
                    {file.state === 'uploading' ? t('{percent}% of {size}', { percent: Math.round(file.progress * 100), size: sizeText(file.size) }) : sizeText(file.size)}
                  </span>
                </span>
                <button type="button" className="icon-button chat-file-remove" aria-label={t('Remove {name}', { name: file.name })} onClick={() => onRemoveFile(file.key)}>
                  <CloseIcon size={11} />
                </button>
                {file.state === 'uploading' && (
                  <span
                    className="chat-file-bar"
                    role="progressbar"
                    aria-label={t('Sending {name}', { name: file.name })}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(file.progress * 100)}
                  >
                    <span style={{ width: `${Math.round(file.progress * 100)}%` }} />
                  </span>
                )}
                {file.error && (
                  <p className="chat-file-error" role="alert">
                    {file.error}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        {voice.isOn && <VoiceLine voice={voice} />}
        {attachError && (
          <p className="form-error chat-attach-error" role="alert">
            {attachError}
          </p>
        )}
        <form
          className="chat-composer"
          // The message stays in the input's place, shown as sent, while it waits for the workspace.
          data-waiting={waitingForWake ? '' : undefined}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <button
            type="button"
            className="chat-attach"
            aria-label={t('Attach files')}
            title={noWorkspace ? t('No AI yet') : (uploadsWhy ?? t('Attach files: choose them, drop them on the chat, or paste a picture'))}
            data-unavailable={uploadsWhy ? '' : undefined}
            disabled={blocked || files.length >= MAX_FILES}
            onClick={() => {
              if (uploadsWhy) setAttachError(uploadsWhy);
              else pickerRef.current?.click();
            }}
          >
            <PaperclipIcon size={16} />
          </button>
          <input
            ref={pickerRef}
            className="chat-picker"
            type="file"
            multiple
            hidden
            aria-label={t('Files to attach')}
            onChange={(event) => {
              attach([...(event.target.files ?? [])]);
              event.target.value = '';
            }}
          />
          <textarea
            ref={inputRef}
            className="chat-input"
            aria-label={
              tileTitle !== null ? t('Message in the chat of {title}', { title: tileTitle }) : mode === 'assistant' ? t('Message to the assistant') : t('Message to the builder')
            }
            placeholder={
              status === 'getting-ready' && fresh
                ? t('Getting {agent} ready…', { agent: AGENT_SERVICES[fresh.agent] })
                : status === 'no-workspace'
                  ? t('No AI yet')
                  : blocked
                  ? !online
                    ? neverConnected(state) ? t('No AI yet') : t('AI offline')
                    : t('Connect your AI')
                  : tileTitle !== null
                    ? t('Ask about {title}', { title: tileTitle })
                    : mode === 'assistant'
                    ? t('Ask the assistant')
                    : t('Ask the builder#input')
            }
            rows={1}
            maxLength={TEXT_MAX}
            value={text}
            disabled={blocked}
            onChange={(event) => {
              setText(event.target.value);
              voice.wrote(event.target.value);
              setError(null);
              // A changed message is a new one: it waits for the user, not for the server.
              if (waitingFor && event.target.value.trim() !== state.outbox[conversation]?.text) client.dropOutbox(conversation);
              fitInput(event.target);
            }}
            onPaste={(event) => {
              // A picture (or any file) pasted is attached; pasted text stays text.
              const pasted = [...event.clipboardData.files];
              if (pasted.length === 0) return;
              event.preventDefault();
              attach(pasted);
            }}
            onKeyDown={(event) => {
              // Tab completes the first command that fits what was typed.
              if (event.key === 'Tab' && !event.shiftKey && /^\/[a-z]*$/i.test(text)) {
                const first = CHAT_COMMANDS.find((c) => c.name.startsWith(text.toLowerCase()));
                if (first && first.name !== text) {
                  event.preventDefault();
                  setText(first.name === '/model' || first.name === '/effort' ? `${first.name} ` : first.name);
                  return;
                }
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
          />
          {voice.offered && <MicrophoneButton voice={voice} disabled={blocked} />}
          <button
            type="submit"
            className="chat-send"
            aria-label={t('Send')}
            title={uploading ? t('Waiting for the files to arrive') : failedFiles ? t('Remove the files that could not be attached first') : undefined}
            disabled={blocked || sending || uploading || failedFiles || (!text.trim() && readyFiles.length === 0)}
          >
            {sending ? <SpinnerIcon size={14} /> : <SendIcon size={15} />}
          </button>
        </form>
        {error && (
          <p className="form-error chat-error" role="alert">
            {error}
          </p>
        )}
        {!error && waitingFor && (
          <p className="chat-waiting" role="status">
            <SpinnerIcon size={12} />
            {waitingFor === 'server' ? waitingForServer() : waitingForWorkspace()}
          </p>
        )}
        {!error && !waitingFor && waitingForWake && (
          <p className="chat-waiting" role="status" data-testid="chat-waiting-wake">
            <SpinnerIcon size={12} />
            {t('Waiting for your AI… Your message goes as soon as it is awake.')}
          </p>
        )}
        {/* Only what matters now: a long text's length, and messages that wait for a run. */}
        {(long || queued > 0) && (
          <p className="chat-hint">
            <Facts
              of={[
                long && `${formatNumber(text.length)} / ${formatNumber(TEXT_MAX)}`,
                queued > 0 &&
                  (mode === 'assistant'
                    ? t('{n} waiting in the assistant’s chats (the board’s and the tile chats)|{n} waiting in the assistant’s chats (the board’s and the tile chats)', { n: queued })
                    : t('{n} waiting|{n} waiting', { n: queued })),
              ]}
            />
          </p>
        )}
      </footer>
    </div>
  );
}

function RoutineLabel({ title }: { title: string }) {
  return (
    <span className="chat-routine" title={t('A routine ran this by itself')}>
      <ClockIcon size={11} />
      <span>{title}</span>
    </span>
  );
}

/** What a failed request offers; a function is null where it cannot be done now. */
interface SendAgain {
  again: (() => void) | null;
  elsewhere: (() => void) | null;
  /** The one other AI it would go to; null where the person chooses among several. */
  elsewhereName: string | null;
  /** The builder's: what it had changed before it failed is still there. */
  changed: boolean;
  busy: boolean;
}

interface MessageProps {
  message: ChatMessage;
  /** Puts a notice's suggestion into the input. */
  onSuggest?: (text: string) => void;
  waiting: boolean;
  onSignIn?: () => void;
  /** On the last notice of a run the agent could not do: what to do now, while it still applies. */
  unavailableAction?: { label: string; run: () => void } | null;
  /** On the last notice that another agent took over: the choice, while it is still open. */
  takeoverActions?: { label: string; run: () => void }[] | null;
  /** On the notice of a request that failed, while nothing was answered since. */
  sendAgain?: SendAgain | null;
  /** The suggestion went to the builder already. */
  passedOn: boolean;
  onPassOn?: () => void;
}

function Message({ message, onSuggest, waiting, onSignIn, unavailableAction, takeoverActions, sendAgain, passedOn, onPassOn }: MessageProps) {
  const time = fullTime(message.at);
  if (message.role === 'notice') {
    if (message.notice === 'conversation') {
      return (
        <p className="chat-divider" role="separator">
          <span>{t('New conversation')}</span>
        </p>
      );
    }
    // How much internet a run had: less than asked is a calm fact; more is not,
    // as its code says.
    const more = message.notice === 'internet' && (message.textSaid?.code.startsWith('chat.internet.more') ?? false);
    const tone =
      message.notice === 'auth' || message.notice === 'failed'
        ? 'danger'
        : message.notice === 'reverted' || message.notice === 'model' || message.notice === 'routine' || message.notice === 'unavailable' || message.notice === 'attachment' || message.notice === 'channel' || more
          ? 'warning'
          : message.notice === 'signed-in' || message.notice === 'welcome'
            ? 'success'
            : message.notice === 'command'
              ? 'info'
              : 'muted';
    return (
      <div className="chat-notice" data-tone={tone} data-notice={message.notice} title={time}>
        {tone === 'danger' ? (
          <AlertIcon size={13} />
        ) : tone === 'warning' ? (
          <WarningIcon size={13} />
        ) : tone === 'success' ? (
          <CheckIcon size={13} />
        ) : message.notice === 'internet' ? (
          <GlobeIcon size={13} />
        ) : message.notice === 'agent' ? (
          // Another agent answers the chat now; a calm fact.
          <AgentIcon size={13} />
        ) : message.notice === 'told' ? (
          // What the assistant sent outside the board on purpose, as it was sent.
          <SendIcon size={13} />
        ) : tone === 'info' ? (
          <CommandIcon />
        ) : (
          <StopIcon size={10} />
        )}
        <div className="chat-notice-text">
          {message.routine && <strong className="chat-notice-routine">{message.routine.title}: </strong>}
          {message.notice === 'told' && <strong className="chat-notice-routine">{message.channel === 'mail' ? t('Sent to you by mail:') : message.channel === 'device' ? t('Sent to your devices:') : t('Sent to you on Telegram:')} </strong>}
          {/* The hub's or the runner's sentence in the page's language. */}
          <Markdown text={withoutFileRefs(saidText(message.text, message.textSaid), message.files)} />
          {message.files && message.files.length > 0 && <GivenFiles files={message.files} />}
        </div>
        {message.notice === 'auth' && onSignIn && (
          <button type="button" className="button button-small" onClick={onSignIn}>
            {t('Sign in again')}
          </button>
        )}
        {message.notice === 'unavailable' && unavailableAction && (
          <button type="button" className="button button-small" onClick={unavailableAction.run}>
            {unavailableAction.label}
          </button>
        )}
        {sendAgain && (
          <div className="chat-notice-actions chat-again">
            {sendAgain.changed && <p className="chat-again-note">{t('What the builder had changed by then is still there.')}</p>}
            {sendAgain.again && (
              <button type="button" className="button button-small button-primary" disabled={sendAgain.busy} onClick={sendAgain.again}>
                {t('Send again')}
              </button>
            )}
            {sendAgain.elsewhere && (
              <button type="button" className="button button-small" disabled={sendAgain.busy} title={sendAgain.elsewhereName ? t('Sends it again to {agent}, which answers from then on', { agent: sendAgain.elsewhereName }) : undefined} onClick={sendAgain.elsewhere}>
                {t('Use another AI')}
              </button>
            )}
          </div>
        )}
        {message.notice === 'workspace' && message.textSaid?.code === 'workspace.handover_left' && (
          // What the workspace did not take, kept for a time.
          <div className="chat-notice-actions">
            <a className="button button-small" href="/api/me/workspace/left" download data-testid="handover-left-download">
              {t('Download these files')}
            </a>
          </div>
        )}
        {message.notice === 'agent' && takeoverActions && (
          <div className="chat-notice-actions">
            {takeoverActions.map((action, i) => (
              <button key={action.label} type="button" className={`button button-small${i === 0 ? ' button-primary' : ''}`} onClick={action.run}>
                {action.label}
              </button>
            ))}
          </div>
        )}
        {message.suggestions && message.suggestions.length > 0 && onSuggest && (
          <div className="chat-suggests" role="group" aria-label={t('Suggestions: put one into your message')}>
            {message.suggestions.map((suggestion, index) => {
              // In the page's language, and so into the input.
              const words = saidText(suggestion, message.suggestionsSaid?.[index]);
              return (
                <button key={suggestion} type="button" className="chat-suggest" onClick={() => onSuggest(words)}>
                  {words}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }
  return (
    <div
      className="chat-msg"
      data-role={message.role}
      data-waiting={waiting ? '' : undefined}
      data-routine={message.routine ? '' : undefined}
      data-message={message.id}
      // A jump from the marks at the chat's edge brings the focus here (ChatTopics.tsx).
      tabIndex={message.role === 'user' || message.routine ? -1 : undefined}
    >
      {message.routine && <RoutineLabel title={message.routine.title} />}
      {(message.text || !message.attachments?.length) && (
        <div className="chat-bubble" title={time}>
          {/* An answer the hub wrote itself (a suggestion only) has its code; the agent's own words have none. */}
          {message.role === 'agent' ? <Markdown text={withoutFileRefs(saidText(message.text, message.textSaid), message.files)} /> : message.text}
        </div>
      )}
      {/* Pictures and downloadable files handed over from the workspace. */}
      {message.files && message.files.length > 0 && <GivenFiles files={message.files} />}
      {/* A message that came through a channel says so. */}
      {message.role === 'user' && message.channel === 'telegram' && (
        <p className="chat-msg-via" data-testid="chat-via">
          {t('Written on Telegram')}
        </p>
      )}
      {/* A message an app of the person's sent (apps with access) names the app. */}
      {message.role === 'user' && message.app && (
        <p className="chat-msg-via" data-testid="chat-via-app">
          {t('Sent from {app}', { app: message.app })}
        </p>
      )}
      {/* The files it carried: name and size, and a picture's preview; never the file. */}
      {message.attachments && message.attachments.length > 0 && (
        <ul className="chat-msg-files" aria-label={t('Attached files')} title={message.text ? undefined : time}>
          {message.attachments.map((file) => (
            <li key={file.id} className="chat-msg-file" data-preview={file.preview ? '' : undefined}>
              {file.preview ? <img className="chat-msg-file-preview" src={file.preview} alt={file.name} /> : <FileIcon size={13} />}
              <span className="chat-file-name" title={file.name}>
                {file.name}
              </span>
              <span className="chat-file-size">{sizeText(file.size)}</span>
            </li>
          ))}
        </ul>
      )}
      {message.suggestion && (
        <div className="chat-suggestion">
          <p className="chat-suggestion-label">
            <WrenchIcon size={12} />
            {t('Suggestion for the builder')}
          </p>
          <p className="chat-suggestion-text">{message.suggestion.request}</p>
          {onPassOn &&
            (passedOn ? (
              <p className="chat-suggestion-sent">
                <CheckIcon size={12} /> {t('Sent to the builder')}
              </p>
            ) : (
              <button type="button" className="button button-small button-primary" onClick={onPassOn}>
                <WrenchIcon size={12} />
                {t('Ask the builder')}
              </button>
            ))}
        </div>
      )}
      {/* Which model answered, for whoever wants to know. */}
      {message.model && (
        <details className="quiet-details">
          <summary>{t('Details')}</summary>
          <p>
            {t('Model')}: <span className="chat-model">{message.model}</span>
          </p>
        </details>
      )}
      {waiting && <span className="chat-waiting">{t('Waiting for your AI')}</span>}
    </div>
  );
}

/** Pictures shown inline, non-pictures as download links, expired with notice. */
/**
 * A reference the board shows under the text (`file:<24 hex>`) reads in
 * the text as the file's name, not as its id.
 */
function withoutFileRefs(text: string, files: ChatMessage['files']): string {
  if (!files || files.length === 0) return text;
  const names = new Map(files.map((f) => [f.id, f.name]));
  return text.replace(/\bfile:([0-9a-f]{24})\b/g, (whole, id: string) => {
    const name = names.get(id);
    return name ? `“${name}”` : whole;
  });
}

function GivenFiles({ files }: { files: NonNullable<ChatMessage['files']> }) {
  return (
    <ul className="chat-given-files" aria-label={t('Files from your AI')}>
      {files.map((file) => (
        <li key={file.id} className="chat-given-file" data-picture={file.picture && !file.expired ? '' : undefined} data-expired={file.expired ? '' : undefined}>
          {file.expired ? (
            <span className="chat-given-expired">
              <FileIcon size={13} />
              <span>{t('{name} — removed after 30 days', { name: file.name })}</span>
            </span>
          ) : !file.url ? (
            // Named but with no address for this view (a stream of no session): only its name.
            <span className="chat-given-expired">
              <FileIcon size={13} />
              <Facts of={[file.name, sizeText(file.size)]} />
            </span>
          ) : file.picture ? (
            <>
              <img className="chat-given-picture" src={file.url} alt={file.name} loading="lazy" />
              <span className="chat-given-meta">
                <span className="chat-file-name" title={file.name}>
                  {file.name}
                </span>
                <span className="chat-file-size">{sizeText(file.size)}</span>
              </span>
            </>
          ) : (
            <a className="chat-given-download" href={file.url} download={file.name} rel="noreferrer">
              <FileIcon size={13} />
              <span className="chat-file-name" title={file.name}>
                {file.name}
              </span>
              <span className="chat-file-size">{sizeText(file.size)}</span>
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A slash: the answer to a chat command. */
function CommandIcon() {
  return (
    <span className="chat-command-icon" aria-hidden="true">
      /
    </span>
  );
}

/**
 * The hub's chat commands, offered while the user types the first word of a
 * message that starts with "/". Anything else that starts with "/" goes to the agent as it is.
 */
function CommandSuggestions({ text, onPick }: { text: string; onPick: (command: string) => void }) {
  if (!/^\/[a-z]*$/i.test(text)) return null;
  const typed = text.toLowerCase();
  const matches = CHAT_COMMANDS.filter((c) => c.name.startsWith(typed));
  return (
    <ul className="chat-commands" role="listbox" aria-label={t('Chat commands')}>
      {matches.map((command) => (
        <li key={command.name} role="option" aria-selected={false}>
          <button
            type="button"
            className="chat-command"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(command.name)}
          >
            <code>{command.usage}</code>
            <span>{COMMAND_TEXT[command.name]()}</span>
          </button>
        </li>
      ))}
      {matches.length === 0 && <li className="chat-command-other">{t('Not a board command: it goes to your AI as it is.')}</li>}
    </ul>
  );
}
