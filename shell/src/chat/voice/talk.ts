// A conversation by voice: somebody speaks, a pause sends what they said, the answer is read to them, and
// it is their turn again. The microphone is open only in their turn: nothing hears them while the AI works
// or their device speaks, which would hear itself.
//
// This is the order of things alone. What the device does and what the chat does is given to it, so a test
// can go through it without either (shell/test/talk.test.ts).

import type { Heard } from './phrases.ts';

export type TalkState =
  | 'off'
  /** The browser opens the microphone, and may ask the person first. */
  | 'opening'
  | 'listening'
  /** The microphone is off again, and the last words are on their way. */
  | 'writing'
  | 'sending'
  /** The AI works on it. */
  | 'waiting'
  | 'reading'
  /** Nobody spoke for a while, or something went wrong. It goes on with a press. */
  | 'paused';

export interface Device {
  /** Opens the microphone; it rejects when there is none for the page. `lost` says that it went away by itself. */
  open(heard: Heard, lost: () => void): Promise<{ close(): void }>;
  /** The words of a phrase, from the server; empty when there are none in it. */
  words(sound: Int16Array<ArrayBuffer>): Promise<string>;
  /** Reads an answer aloud; null when the device has no voice for it. */
  read(answer: string): { done: Promise<void>; stop(): void } | null;
  /** The person looks at another page, or types a password: no microphone opens by itself then. */
  isElsewhere(): boolean;
}

export interface TheChat {
  /** Adds words to the message. */
  write(words: string): void;
  /** Sends the message as it stands: the run that answers it, `null` for none; it rejects when it did not go. */
  send(): Promise<string | null>;
}

export interface Pace {
  /** So long a pause sends the message. */
  sends: number;
  /** After so long without a word the microphone goes off, and after longer when the person has an answer to read. */
  rests: number;
  restsWhileReading: number;
}

export interface Talking {
  state: TalkState;
  /** The run whose answer is waited for. */
  run: string | null;
  /** A pause sends the message: not one that the person writes on by hand. */
  sendsItself: boolean;
}

const OFF: Talking = { state: 'off', run: null, sendsItself: true };

export class Talk {
  readonly #device: Device;
  readonly #chat: TheChat;
  readonly #pace: Pace;
  readonly #changed: (now: Talking) => void;
  /** Something did not work; the talk paused, or ended when there is no microphone. */
  readonly #trouble: (error: unknown) => void;
  readonly #level: (level: number) => void;

  #now = OFF;
  /** Counts what the person or the device decided, so that what was under way before knows that it is over. */
  #turn = 0;
  #microphone: { close(): void } | null = null;
  #speaking: { stop(): void } | null = null;
  /** The phrases become words one after the other, in the order in which they were said. */
  #writing: Promise<void> = Promise.resolve();
  #unwritten = 0;
  #hasWords = false;
  /** The last answer was not read aloud: the person reads it before they say more. */
  #theyRead = false;
  /** Whether the answers are read aloud. */
  aloud: boolean;

  constructor(device: Device, chat: TheChat, pace: Pace, tells: { changed: (now: Talking) => void; trouble: (error: unknown) => void; level: (level: number) => void }, aloud: boolean) {
    this.#device = device;
    this.#chat = chat;
    this.#pace = pace;
    this.#changed = tells.changed;
    this.#trouble = tells.trouble;
    this.#level = tells.level;
    this.aloud = aloud;
  }

  get now(): Talking {
    return this.#now;
  }

  /** The microphone's button: the person wants to speak, or is done speaking and keeps the words to themselves. */
  press(): void {
    const { state } = this.#now;
    if (state === 'opening' || state === 'listening') this.end();
    else if (state !== 'writing' && state !== 'sending') void this.#listen();
  }

  /** It is over. What was said until now is still written into the message. */
  end(): void {
    this.#close(() => this.#set(OFF));
  }

  /** The chat goes away, and nothing of it goes on. */
  drop(): void {
    this.#turn++;
    this.#microphone?.close();
    this.#speaking?.stop();
    this.#microphone = this.#speaking = null;
    this.#now = OFF;
  }

  /** Whether the message has something that the person wrote by hand: it is then sent when they say so. */
  byHand(has: boolean): void {
    if (this.#now.sendsItself === has) this.#set({ ...this.#now, sendsItself: !has });
  }

  /** Sends the message now, with what is still being said. */
  send(): void {
    if (this.#now.state !== 'sending') this.#close(() => void this.#send());
  }

  /** The person went elsewhere (`isElsewhere`), and nothing hears them there. */
  elsewhere(): void {
    if (this.#now.state === 'opening' || this.#now.state === 'listening') this.#close(() => this.#rest());
  }

  /** The run it waited for is over: its answer, or what the chat says instead. */
  answered(answer: string): void {
    if (this.#now.state !== 'waiting') return;
    const speaking = this.aloud ? this.#device.read(answer) : null;
    this.#theyRead = speaking === null;
    if (speaking === null) return this.#theirTurn();
    const turn = ++this.#turn;
    this.#speaking = speaking;
    this.#set({ ...this.#now, state: 'reading', run: null });
    void speaking.done.then(() => {
      if (turn === this.#turn) this.#theirTurn();
    });
  }

  /** Answers are read aloud from now on, or no more: one that is being read stops. */
  reads(aloud: boolean): void {
    this.aloud = aloud;
    if (aloud || this.#now.state !== 'reading') return;
    this.#theyRead = true;
    this.#theirTurn();
  }

  #set(now: Talking): void {
    this.#now = now;
    this.#changed(now);
  }

  #rest(): void {
    this.#set({ ...this.#now, state: 'paused', run: null });
  }

  /** The talk goes on with the person, by itself. */
  #theirTurn(): void {
    if (this.#device.isElsewhere()) this.#close(() => this.#rest());
    else void this.#listen();
  }

  async #listen(): Promise<void> {
    const turn = ++this.#turn;
    const isOver = () => turn !== this.#turn;
    this.#speaking?.stop();
    this.#speaking = null;
    this.#set({ ...this.#now, state: 'opening', run: null });
    const heard: Heard = {
      phrase: (sound) => this.#write(sound),
      level: (level) => this.#level(level),
      quiet: (ms) => {
        if (isOver() || this.#now.state !== 'listening' || this.#unwritten > 0) return;
        if (this.#hasWords && this.#now.sendsItself ? ms >= this.#pace.sends : ms >= (this.#theyRead ? this.#pace.restsWhileReading : this.#pace.rests)) {
          if (this.#hasWords && this.#now.sendsItself) this.send();
          else this.#close(() => this.#rest());
        }
      },
    };
    try {
      const microphone = await this.#device.open(heard, () => {
        if (!isOver()) this.#close(() => this.#rest());
      });
      if (isOver()) return microphone.close();
      this.#microphone = microphone;
      this.#set({ ...this.#now, state: 'listening' });
    } catch (error) {
      if (isOver()) return;
      this.#set(OFF);
      this.#trouble(error);
    }
  }

  /** A phrase becomes words, after those before it. */
  #write(sound: Int16Array<ArrayBuffer>): void {
    this.#unwritten++;
    this.#writing = this.#writing.then(async () => {
      try {
        const words = (await this.#device.words(sound)).trim();
        if (!words) return;
        this.#hasWords = true;
        this.#chat.write(words);
      } catch (error) {
        this.#close(() => this.#rest());
        this.#trouble(error);
      } finally {
        this.#unwritten--;
      }
    });
  }

  /** The microphone goes off and the voice is quiet, and when the last words are written, `then` is what comes. */
  #close(then: () => void): void {
    const turn = ++this.#turn;
    this.#speaking?.stop();
    // What is being said becomes a phrase with this.
    this.#microphone?.close();
    this.#microphone = this.#speaking = null;
    if (this.#unwritten === 0) return then();
    this.#set({ ...this.#now, state: 'writing', run: null });
    void this.#writing.then(() => {
      if (turn === this.#turn) then();
    });
  }

  async #send(): Promise<void> {
    const turn = ++this.#turn;
    this.#set({ ...this.#now, state: 'sending', run: null });
    try {
      const run = await this.#chat.send();
      this.#hasWords = false;
      if (turn !== this.#turn) return;
      this.#set({ state: 'waiting', run, sendsItself: true });
      // Nothing runs that would answer: it is the person's turn again.
      if (run === null) this.#theirTurn();
    } catch {
      // The chat itself says why.
      if (turn === this.#turn) this.#rest();
    }
  }
}
