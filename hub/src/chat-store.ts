// The chat as the hub asks for it: what was said in each conversation of an account, the runs of its
// agents, and which agent session a conversation goes on with. All of it is in the account's file
// (account-files.ts), a message as the page gets it and a run as the hub's own record of it; here is what
// can be asked, in TypeScript's types.

import type { AccountFiles } from './account-files.ts';
import type { ChatMessage, ChatRun, Conversation, RunAgentName } from './shared/types.ts';

/** What stands under an agent's answer besides its text. */
export type AnswerParts = Pick<ChatMessage, 'suggestion' | 'offers' | 'prepared' | 'changedOffered' | 'playbooks' | 'contents' | 'proposed' | 'next'>;

/** A run as it is kept: what the page sees of it, and what the hub needs to start it, to go on with it and to end it. */
export interface StoredRun extends ChatRun {
  /** The message it answers; null for a routine's. */
  message: string | null;
  /** The agent session it is in (`cv_…`, or a routine's own), and whether it starts that. The store names a conversation's. */
  session: string;
  startsSession: boolean;
  /** When its message or its routine was taken. */
  takenAt: string;
  /** Its message goes to the agent as it is: a command of the CLI's own, or a skill of the person's. */
  raw: boolean;
  /** The person who sent its message while acting for a page account; left out for the account's own. */
  sentBy?: string;
  /** A routine's: what the agent is asked, until it went to the runner, and whether it may end without a word. */
  prompt?: string;
  quiet?: boolean;
  /** The model and the thinking level it was started with; null for the CLI's own. */
  model?: string | null;
  effort?: string | null;
  /** The SHA-256 of its run token, while it runs. */
  token?: string;
  /** What it has for the space under its answer so far. */
  under: AnswerParts;
  /** How many texts it sent to the person outside the board. */
  told: number;
}

/** A run that waits or goes, with the message it answers. */
export interface RunAndMessage {
  run: StoredRun;
  message: ChatMessage | null;
}

/** What came of a message whose key was used before: with its run (null when it is gone), or with the hub's answer to a command. */
export interface TakenBefore extends RunAndMessage {
  message: ChatMessage;
  answer: ChatMessage | null;
}

/** A message with its run, and where it stands among all of the account's. */
export interface Placed {
  seq: number;
  message: ChatMessage;
  run: StoredRun | null;
}

/** What routines wrote that an agent session was not told: in its own conversation, and in each of those asked for besides, the newest first. */
export interface Unheard {
  /** Where the message stands that is answered; null when it is gone. */
  message: number | null;
  here: Placed[];
  phone: Placed[][];
}

/** A run with everything that came of it. */
export interface RunReport extends RunAndMessage {
  /** What its message was sent with. */
  key: string | null;
  answer: ChatMessage | null;
  /** The notice that it left no answer. */
  failure: ChatMessage | null;
}

/** The agent session of a conversation, and whether the next run starts it. */
export interface ConversationSession {
  conversation: Conversation;
  session: string;
  fresh: boolean;
}

export class ChatStore {
  readonly #files: AccountFiles;

  constructor(files: AccountFiles) {
    this.#files = files;
  }

  async #ask<T>(user: string, question: string, about?: object): Promise<T> {
    return (await this.#files.ask<T>(user, { chat: about ? { [question]: about } : question })).said;
  }

  /** The runs that wait or go, of every account; the first asked first. */
  underway(): Promise<{ account: string; runs: RunAndMessage[] }[]> {
    return this.#files.underway<StoredRun, ChatMessage>();
  }

  /**
   * Keeps a person's message with the run that answers it, or without one when the hub answers it itself.
   * `session` names the conversation's agent session where it has none. Answers with the session the run
   * is in; or, when the key was used before, with what came of that message, and nothing is kept.
   */
  post(user: string, message: ChatMessage, key: string | null, run: StoredRun | null, session: string): Promise<{ taken: TakenBefore } | { kept: { session: string; fresh: boolean } | null }> {
    return this.#ask(user, 'post', { message, key, run, session });
  }

  /** Keeps what became of a run, and what is said with that, all or nothing. */
  keep(user: string, run: StoredRun | null, messages: readonly ChatMessage[] = []): Promise<null> {
    return this.#ask(user, 'keep', { run, messages });
  }

  /** The conversation's next run starts the agent session `session`; answers with the divider that stands there then. */
  newSession(user: string, session: string, divider: ChatMessage): Promise<ChatMessage> {
    return this.#ask(user, 'newSession', { session, divider });
  }

  /** Deletes a conversation; answers with the ids of the files its messages carried. */
  end(user: string, conversation: Conversation): Promise<string[]> {
    return this.#ask(user, 'end', { conversation });
  }

  /** The newest messages of a conversation, or of all of them (null); the oldest first. */
  messages(user: string, conversation: Conversation | null, newest: number): Promise<ChatMessage[]> {
    return this.#ask(user, 'messages', { conversation, newest });
  }

  /** What came of the message with this key; null when no message has it. */
  taken(user: string, key: string): Promise<TakenBefore | null> {
    return this.#ask(user, 'taken', { key });
  }

  /** Of these kinds of notices, the one the conversation had last. */
  lastNotice<Kind extends NonNullable<ChatMessage['notice']>>(user: string, conversation: Conversation, kinds: readonly Kind[]): Promise<Kind | null> {
    return this.#ask(user, 'lastNotice', { conversation, kinds });
  }

  /** Those of these runs that are kept. */
  runs(user: string, ids: readonly string[]): Promise<StoredRun[]> {
    return this.#ask(user, 'runs', { ids });
  }

  report(user: string, run: string): Promise<RunReport | null> {
    return this.#ask(user, 'report', { run });
  }

  /** The runs whose ids go on with one of these marks after `run_`, each with the id of its answer when that is among the `newest` messages of its conversation. */
  marked(user: string, marks: readonly string[], newest: number): Promise<{ run: StoredRun; answer: string | null }[]> {
    return this.#ask(user, 'marked', { marks, newest });
  }

  /** For each of these routines the last run that ended well since a time and left an answer, with that. */
  reports(user: string, routines: readonly string[], since: string): Promise<{ run: StoredRun; answer: ChatMessage }[]> {
    return this.#ask(user, 'reports', { routines, since });
  }

  /**
   * Since when what happened is news to a run: for a routine's, when that last ran and ended well; for a
   * chat's, when the run began that answered there last, or the conversation. Null when nothing says.
   */
  newsSince(user: string, run: { conversation: Conversation; agent: RunAgentName; routine: string | null; run: string }): Promise<string | null> {
    return this.#ask(user, 'newsSince', run);
  }

  /**
   * What routines wrote in the conversation of a message since `agent` last answered there; for a message
   * from the phone also what they wrote in the conversations `phone` since a time.
   */
  unheard(user: string, about: { conversation: Conversation; agent: RunAgentName; message: string; phone: readonly Conversation[]; since: string; newest: number }): Promise<Unheard> {
    return this.#ask(user, 'unheard', about);
  }

  /** What a routine wrote in a conversation, the newest first. */
  byRoutine(user: string, conversation: Conversation, routine: string, newest: number): Promise<Placed[]> {
    return this.#ask(user, 'byRoutine', { conversation, routine, newest });
  }

  /** What was said in a conversation after the message at `after`, and by the person while the run `run` went; the newest first. */
  sinceRun(user: string, conversation: Conversation, run: string, after: number, newest: number): Promise<Placed[]> {
    return this.#ask(user, 'sinceRun', { conversation, run, after, newest });
  }

  sessions(user: string): Promise<ConversationSession[]> {
    return this.#ask(user, 'sessions');
  }

  /** How many messages the account has. */
  count(user: string): Promise<number> {
    return this.#ask(user, 'count');
  }

  /** Replaces the account's messages and sessions by an archive's. Its runs that ended go; those under way stay, as the hub has them. */
  async import(user: string, chat: { messages: readonly ChatMessage[]; sessions: readonly ConversationSession[] }): Promise<void> {
    await this.#ask(user, 'import', chat);
  }
}
