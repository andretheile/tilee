// The cursor in the field of a conversation.

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useHeld } from '../parts/held.ts';
import type { Conversation } from '../server/index.ts';
import { putInto } from './input.ts';
import { isWholeScreen } from './use-opening.ts';
import type { Standing } from './use-standing.ts';

/** As tall as its text needs, up to a few lines. */
const HEIGHT_MAX = 168;

export function fit(field: HTMLTextAreaElement): void {
  field.style.height = 'auto';
  field.style.height = `${Math.min(field.scrollHeight, HEIGHT_MAX)}px`;
}

export interface Field {
  ref: RefObject<HTMLTextAreaElement | null>;
  focus: () => void;
}

/**
 * The cursor goes into the field at once, or, the first time, when the field takes text once the chat has loaded. Then only
 * on a desk (a phone's keyboard would come up over what the person reads), and only while they have not gone elsewhere: no
 * press outside the chat, no Tab, the focus where it was. `lateSince`: the chat was open before the field was there, so the
 * person may be elsewhere already than where the focus was then (a tile's "…", whose menu opened the chat).
 */
function useFirstFocus(field: RefObject<HTMLTextAreaElement | null>, { status, blocked }: Standing, lateSince: Element | null): void {
  const awaits = useRef<Element | null | undefined>(undefined);
  useEffect(() => {
    if (lateSince && document.activeElement !== document.body && document.activeElement !== lateSince) return;
    if (!blocked && !lateSince) {
      field.current?.focus();
      return;
    }
    if (isWholeScreen() || window.matchMedia('(pointer: coarse)').matches) return;
    awaits.current = document.activeElement;
    const gone = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Tab' : !(event.target instanceof Element && event.target.closest('#chat-panel'))) awaits.current = undefined;
    };
    document.addEventListener('pointerdown', gone, true);
    document.addEventListener('keydown', gone, true);
    return () => {
      awaits.current = undefined;
      document.removeEventListener('pointerdown', gone, true);
      document.removeEventListener('keydown', gone, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the conversation is drawn: `blocked` as it is then
  }, []);
  useEffect(() => {
    if (awaits.current === undefined || status === 'loading') return;
    const before = awaits.current;
    awaits.current = undefined;
    const now = document.activeElement;
    if (!blocked && (now === before || now === null || now === document.body)) field.current?.focus();
  }, [field, status, blocked]);
}

export function useField(conversation: Conversation, standing: Standing, lateSince: Element | null): Field {
  const { blocked } = standing;
  const ref = useRef<HTMLTextAreaElement>(null);
  useFirstFocus(ref, standing, lateSince);
  // Text put in from elsewhere: the cursor at its end, and the field as tall as it needs, once the field takes the focus
  // (it waits while the chat is loading).
  const put = useHeld(putInto);
  const wasPut = useRef(false);
  useEffect(() => {
    if (put?.conversation === conversation) {
      wasPut.current = true;
      putInto.set(null);
    }
    const field = ref.current;
    if (!wasPut.current || blocked || !field) return;
    wasPut.current = false;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    fit(field);
  }, [put, conversation, blocked]);
  const focus = useCallback(() => ref.current?.focus(), []);
  return { ref, focus };
}
