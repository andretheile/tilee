// The message that the person writes, or says, and how it goes. They may go on writing while a message is on its way: what
// they write then is theirs and never cleared, and a different message sent then goes right after the one before it.

import { useLayoutEffect, useRef, useState } from 'react';
import { useHeld } from '../parts/held.ts';
import type { ChatMessage, Conversation } from '../server/index.ts';
import { useSigninOptions } from '../server/index.ts';
import { conversationMode } from '../shared/index.ts';
import type { ChatView } from './conversations.ts';
import { texts, textIn, write } from './input.ts';
import { TEXT_MAX } from './send-words.ts';
import { drop, outbox, send } from './sending.ts';
import type { Asking } from './use-asking.ts';
import type { Attaching } from './use-attaching.ts';
import { fit, type Field } from './use-field.ts';
import type { Follow } from '../parts/use-follow.ts';
import type { Standing } from './use-standing.ts';
import { useVoice, type VoiceInChat } from './voice/use-voice.ts';

/** So long a pause sends what somebody says, in ms. Whoever has something built says more, and thinks in between. */
const PAUSE = { assistant: 1500, builder: 3000 };

export interface Composing {
  text: string;
  /** Puts something into the field that the person chose. */
  change: (text: string) => void;
  /** The person typed. */
  type: (text: string) => void;
  /** Sends what the field holds. */
  send: () => void;
  isSending: boolean;
  voice: VoiceInChat;
}

interface Of {
  conversation: Conversation;
  view: ChatView | null;
  standing: Standing;
  attaching: Attaching;
  asking: Asking;
  field: Field;
  follow: Follow;
}

export function useComposing({ conversation, view, standing: { blocked }, attaching, asking, field, follow }: Of): Composing {
  const text = useHeld(texts)[conversation] ?? '';
  // This server writes down what somebody says.
  const hears = useSigninOptions()?.voice === true;
  const files = useRef(attaching.files);
  files.current = attaching.files;
  const [isSending, setSending] = useState(false);
  /** The message on its way: its text and files. */
  const onItsWay = useRef<string | null>(null);
  const sendAfter = useRef(false);

  /** Sends what the field holds: the message as the hub has it, or null when it did not go. */
  const post = async (): Promise<ChatMessage | null> => {
    const message = textIn(conversation).trim();
    // A message may be files only; it waits until every file has arrived.
    if (blocked || files.current.some(({ state }) => state !== 'ready')) return null;
    const attached = files.current.flatMap(({ key, id, preview }) => (id ? [{ key, id, preview }] : []));
    if (!message && attached.length === 0) return null;
    const signature = `${message}\n${attached.map(({ id }) => id).join(',')}`;
    if (onItsWay.current !== null) {
      // Enter again for the same message does nothing; a new one waits for this one.
      if (signature !== onItsWay.current) sendAfter.current = true;
      return null;
    }
    onItsWay.current = signature;
    setSending(true);
    let sent: ChatMessage | null = null;
    await asking.attempt(async () => {
      sent = await send(message, conversation, attached, voice.mark());
    });
    if (sent) {
      attaching.remove(attached.map(({ key }) => key));
      // Only what was sent leaves the field.
      if (textIn(conversation).trim() === message) {
        write(conversation, '');
        voice.wrote('');
        if (field.ref.current) field.ref.current.style.height = '';
      }
      follow.atEnd.current = true;
    }
    onItsWay.current = null;
    setSending(false);
    // Whoever speaks needs no keyboard, which would come up on a phone.
    if (!voice.isOn) field.focus();
    const isNext = sendAfter.current;
    sendAfter.current = false;
    // After a message that did not go through, the next one waits for the person: the chat says why, and a message that
    // waits for the server must not be replaced by it.
    if (sent && isNext) latest.current();
    return sent;
  };
  const voice = useVoice({
    offered: hears,
    sendsAfter: PAUSE[conversationMode(conversation)],
    chat: view,
    text,
    write: (words) => write(conversation, (now) => `${now.trimEnd()} ${words}`.trimStart().slice(0, TEXT_MAX)),
    post,
    trouble: asking.say,
  });
  const sendNow = () => {
    if (voice.isOn) voice.send();
    else void post();
  };
  const latest = useRef(sendNow);
  latest.current = sendNow;
  // What is spoken makes the field grow as what is typed does.
  useLayoutEffect(() => {
    if (voice.isOn && field.ref.current) fit(field.ref.current);
  }, [text, voice.isOn, field.ref]);

  const change = (next: string) => {
    write(conversation, next);
    asking.say(null);
    // A changed message is a new one: it waits for the person, not for the server.
    const waiting = outbox.get()[conversation];
    if (waiting?.waiting && next.trim() !== waiting.text) drop(conversation);
  };
  return {
    text,
    change,
    type: (next) => {
      change(next);
      voice.wrote(next);
    },
    send: sendNow,
    isSending,
    voice,
  };
}
