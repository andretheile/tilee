// Voice in a chat: what of it a conversation draws, and what its composer tells it.

import { useEffect, useRef, useState, type RefObject } from 'react';
import { errorSentence } from '../../error-sentence.ts';
import { language, t } from '../../i18n/index.ts';
import { still } from '../../lite.ts';
import { askWithBytes, type ChatMessage, type SpokenMessage } from '../../server/index.ts';
import type { ChatView } from '../conversations.ts';
import { canSpeak, onVoices, primeSpeech, readAloud } from './aloud.ts';
import { answerTo } from './answer.ts';
import { canListen, NoMicrophone, openMicrophone } from './microphone.ts';
import { Talk, type Talking } from './talk.ts';

/** Whether answers are read aloud belongs to this browser: one device stands in the kitchen, another at work. */
const ALOUD_KEY = 'voice-aloud';

function keptAloud(): boolean {
  try {
    return window.localStorage.getItem(ALOUD_KEY) !== 'off';
  } catch {
    return true;
  }
}

function keepAloud(on: boolean): void {
  try {
    window.localStorage.setItem(ALOUD_KEY, on ? 'on' : 'off');
  } catch {
    // It holds as long as the chat is open.
  }
}

function troubleText(error: unknown): string {
  if (!(error instanceof NoMicrophone)) return errorSentence(error);
  switch (error.why) {
    case 'blocked':
      return t('This page may not use your microphone. Allow it in the browser, then try again.');
    case 'none':
      return t('This device has no microphone.');
    case 'taken':
      return t('Another program is using your microphone.');
  }
}

/** What somebody says beside a password that they type is not for the chat. */
const isElsewhere = () => document.hidden || document.activeElement?.matches('input[type="password"]') === true;

export interface VoiceInChat {
  /** Nothing when the server cannot hear, or this browser has no microphone for the page. */
  offered: boolean;
  now: Talking;
  isOn: boolean;
  aloud: boolean;
  /** This device has a voice, so that there is a choice. */
  canRead: boolean;
  /** The microphone's button, which shows how loud the person is by its `--voice-level`. */
  button: RefObject<HTMLButtonElement | null>;
  press(): void;
  end(): void;
  setAloud(on: boolean): void;
  /** The person wrote in the field, which holds this now. */
  wrote(text: string): void;
  /** Sends what the field holds, with what is still being said. */
  send(): void;
  /** How the message that the field holds was made; undefined for one that was typed. */
  mark(): SpokenMessage | undefined;
}

interface Of {
  offered: boolean;
  /** So long a pause sends a message, in ms. */
  sendsAfter: number;
  chat: ChatView | null;
  text: string;
  write(words: string): void;
  /** Sends what the field holds; null when it did not go. */
  post(): Promise<ChatMessage | null>;
  trouble(sentence: string | null): void;
}

/** The screen stays on while they talk: a phone that locks itself would end it. */
function useAwake(isTalking: boolean): void {
  useEffect(() => {
    if (!isTalking) return;
    let over = false;
    let lock: WakeLockSentinel | null = null;
    void navigator.wakeLock?.request('screen').then(
      (held) => {
        lock = held;
        if (over) void held.release();
      },
      () => {},
    );
    return () => {
      over = true;
      void lock?.release();
    };
  }, [isTalking]);
}

/** The words of a phrase that somebody said; empty when there are none in it. */
const spokenWords = async (sound: Int16Array<ArrayBuffer>): Promise<string> => (await askWithBytes<{ text: string }>('/api/speech/words', sound)).text;

export function useVoice(of: Of): VoiceInChat {
  const latest = useRef(of);
  latest.current = of;
  const button = useRef<HTMLButtonElement>(null);
  /** Something of what the field holds was spoken. */
  const spoken = useRef(false);
  const [now, setNow] = useState<Talking>({ state: 'off', run: null, sendsItself: true });
  const [aloud, setAloud] = useState(keptAloud);
  const [canRead, setCanRead] = useState(canSpeak);
  useEffect(() => onVoices(() => setCanRead(canSpeak())), []);
  const [talk] = useState(
    () =>
      new Talk(
        {
          open: openMicrophone,
          words: spokenWords,
          read: (answer) => readAloud(answer, language()),
          isElsewhere,
        },
        {
          write: (words) => {
            spoken.current = true;
            latest.current.write(words);
          },
          send: async () => {
            const message = await latest.current.post();
            if (!message) throw new Error('not sent'); // i18n-ignore
            return message.run;
          },
        },
        { sends: of.sendsAfter, rests: 12_000, restsWhileReading: 45_000 },
        {
          changed: setNow,
          trouble: (error) => latest.current.trouble(troubleText(error)),
          level: (loud) => void (still() || button.current?.style.setProperty('--voice-level', loud.toFixed(2))),
        },
        aloud && canRead,
      ),
  );
  useEffect(() => talk.reads(aloud && canRead), [talk, aloud, canRead]);

  const isOn = now.state !== 'off';
  useEffect(() => () => talk.drop(), [talk]);
  useEffect(() => {
    if (!isOn) return;
    const look = () => isElsewhere() && talk.elsewhere();
    document.addEventListener('visibilitychange', look);
    document.addEventListener('focusin', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
      document.removeEventListener('focusin', look);
    };
  }, [talk, isOn]);

  useAwake(isOn && now.state !== 'paused');

  const answer = now.state === 'waiting' && now.run !== null && of.chat ? answerTo(now.run, of.chat) : null;
  useEffect(() => {
    if (answer !== null) talk.answered(answer);
  }, [talk, answer]);

  return {
    offered: of.offered && canListen(),
    now,
    isOn,
    aloud,
    canRead,
    button,
    press() {
      of.trouble(null);
      if (now.state === 'off') {
        if (aloud && canRead) primeSpeech();
        // What was typed before is theirs: speaking adds to it, and they send it.
        if (of.text.trim() && !spoken.current) talk.byHand(true);
      }
      talk.press();
    },
    end: () => talk.end(),
    setAloud(on) {
      setAloud(on);
      keepAloud(on);
      if (on) primeSpeech();
    },
    wrote(text) {
      if (!text.trim()) spoken.current = false;
      if (isOn) talk.byHand(text.trim() !== '');
    },
    send: () => talk.send(),
    mark() {
      if (!spoken.current) return undefined;
      return isOn && aloud && canRead ? 'aloud' : 'read';
    },
  };
}
