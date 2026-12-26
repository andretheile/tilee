// What other areas ask of the chat. Each call says all that there is to know of it, so that nobody who asks needs a look
// into the chat, which does it (page/chat.tsx).

import type { ReactNode } from 'react';
import type { Conversation, MessageTaken } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { doneElsewhere } from './offers.ts';

export interface ChatDockOptions {
  /** The look of the page. */
  tokens: ThemeTokens;
  /** Opens the settings at the person's AIs. */
  onAgents: () => void;
  /** Opens the settings at the internet levels. */
  onInternet: () => void;
  /** Shows the First steps card at its offer to connect an AI, for an account without a workspace. */
  onFirstSteps: () => void;
  /**
   * Runs before the chat opens from the dock (or the shortcut): chooses its conversation. `true`: it asked for a chat that
   * opens by itself once it is there (`about`).
   */
  onShow?: () => boolean | void;
  /** What lies under the chat, where its way back leads: an opened tile's or folder's name; the board when left out. */
  under?: string;
}

/** The chat of a page, for the page to place. */
export interface ChatDock {
  open: boolean;
  /** Opens the chat as it is (its conversation chosen elsewhere). */
  show: () => void;
  close: () => void;
  /** The dock with the chat button, at the foot of the screen; also in an opened tile's sheet. */
  dock: ReactNode;
  /** The look has the button in the top bar here (looks.ts, `chat`): the page shows no dock of its own. */
  inBar: boolean;
  /** The button for the top bar, while `inBar`. */
  bar: ReactNode;
  /** The chat panel while it is open. */
  panel: ReactNode;
}

export const toChat = doneElsewhere<{
  /** The chat on the board, a hook. It opens by itself whenever somebody put something into its input. */
  useDock: (options: ChatDockOptions) => ChatDock;
  /** The same on a page around the board, a hook: the settings and the First steps card that the chat points to open on the board. */
  usePageDock: (options: Pick<ChatDockOptions, 'tokens'>) => ChatDock;
  /** Something that somebody put into its input waits there for it to open. */
  waits: () => boolean;
  /** Whether the person has ever written in a conversation, a hook; undefined while not known. It is found out while `wanted`. */
  useHasWritten: (conversation: Conversation, wanted: boolean) => boolean | undefined;

  /** Has the chat show a conversation once it opens. */
  choose: (conversation: Conversation) => void;
  /** Opens the chat on a conversation. */
  open: (conversation: Conversation) => void;
  /** Opens the chat on what a run answered. */
  showAnswerOf: (conversation: Conversation, run: string) => Promise<void>;
  /** Whether there can be a chat about a tile or a folder: an account has a most of them. */
  canBeAbout: (key: string) => boolean;
  /** Opens the chat about a tile, or about a folder by its key. Where it cannot be opened, the chat says why. */
  about: (key: string, title: string) => Promise<void>;
  /**
   * Opens the chat about a tile with files attached to its message and a request in the input, for the person to send.
   * `chat`: whose chat that is, the tile's own or its folder's.
   */
  takeFiles: (tile: string, chat: { key: string; title: string }, files: readonly File[]) => Promise<void>;

  /** Puts a request into the builder's input, in the place of what was there. The board opens the chat; nothing is sent. */
  askBuilder: (text: string) => void;
  /** The same from what is one press away on the board: what the person typed there and did not send stays, and `request` goes under it. */
  tellBuilder: (request?: string) => void;
  /** Puts a text into the assistant's input; without one it stays as it is. */
  askAssistant: (text?: string) => void;
  /** Sends a text of the page's as the person's message, wherever the page is, without opening the chat: what the hub made of it. */
  send: (text: string, conversation: Conversation) => Promise<MessageTaken>;
}>();
