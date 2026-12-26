// What the notices of a conversation offer to do about what they say, while that still applies.

import { useMemo, useState } from 'react';
import { agents, chooseAgent, startLogin } from '../agents/index.ts';
import { t } from '../i18n/index.ts';
import { useKept, type AgentName, type ChatMessage, type Conversation } from '../server/index.ts';
import { AGENT_SERVICES, conversationMode } from '../shared/index.ts';
import { failedRequests } from './answers.ts';
import type { NoticeOffers, SendAgain, Step } from './Notice.tsx';
import { sendErrorText } from './send-words.ts';
import { send } from './sending.ts';
import type { Asking } from './use-asking.ts';
import type { Composing } from './use-composing.ts';
import type { Field } from './use-field.ts';
import type { Follow } from './use-follow.ts';
import type { Standing } from './use-standing.ts';

interface Of {
  conversation: Conversation;
  messages: readonly ChatMessage[];
  standing: Standing;
  asking: Asking;
  composing: Composing;
  field: Field;
  follow: Follow;
  onAgents: () => void;
  onInternet: () => void;
  onResume: () => void;
}

/** Sends a request that failed once more as it was, to the AI that answers or to another one. */
function useSendAgain({ conversation, asking, composing, field, follow }: Of): { busy: boolean; sendAgain: (request: ChatMessage, to: AgentName | null) => Promise<void> } {
  const [busy, setBusy] = useState(false);
  const sendAgain = async ({ text, attachments }: ChatMessage, to: AgentName | null) => {
    setBusy(true);
    const isDone = await asking.attempt(
      async () => {
        if (to) await chooseAgent(to);
        if (!attachments?.length) await send(text, conversation);
      },
      to ? (failure) => sendErrorText(failure, AGENT_SERVICES[to]) : undefined,
    );
    setBusy(false);
    if (!isDone) return;
    if (attachments?.length) {
      // The hub hands a file over once: the text comes back, the files are the person's to attach again.
      composing.change(text);
      asking.say(t('The files went with the first try. Attach them again, then send.'));
    } else follow.atEnd.current = true;
    // The button that was pressed goes with the failure it stood under.
    field.focus();
  };
  return { busy, sendAgain };
}

export function useNoticeOffers(of: Of): (message: ChatMessage) => NoticeOffers {
  const { conversation, messages, standing, onAgents, onInternet, onResume } = of;
  const { status, blocked, active, available, reachable, others } = standing;
  const { value: ais } = useKept(agents);
  const { busy, sendAgain } = useSendAgain(of);
  const last = (is: (message: ChatMessage) => boolean) => messages.findLast(is)?.id;
  const lastUnavailable = last(({ notice }) => notice === 'unavailable');
  // A run that did not start because its AI cannot be as strict as the level of internet asked: known by its code, never by
  // its words.
  const lastInternet = last(({ notice, textSaid }) => notice === 'unavailable' && textSaid?.code.startsWith('internet.impossible.') === true);
  const lastTakeover = last(({ notice }) => notice === 'agent');
  const failed = useMemo(() => failedRequests(messages), [messages]);

  const signIn: Step | null = active && { label: t('Sign in again'), run: () => startLogin(active) };
  const stepOf = ({ id, notice }: ChatMessage): Step | null => {
    if (notice === 'auth') return signIn;
    if (id === lastInternet) return { label: t('Internet settings'), run: onInternet };
    if (id !== lastUnavailable) return null;
    if (available.kind === 'paused') return { label: t('Resume'), run: onResume };
    return available.kind === 'time-up' || available.kind === 'ended' || available.kind === 'signed-out' ? { label: t('Sign in again'), run: () => void (active && startLogin(active)) } : null;
  };
  // After a takeover, routines wait for the person's own choice.
  const tookOver = ais?.activeChosenBy === 'takeover' ? ais.active : null;
  const choices: readonly Step[] = tookOver
    ? [
        { label: t('Choose {agent}', { agent: AGENT_SERVICES[tookOver] }), run: () => void chooseAgent(tookOver).catch(() => {}) },
        { label: t('Another AI…'), run: onAgents },
      ]
    : [];
  /** Under a failed request: once more, and with the other AI (several: chosen where they are listed). */
  const againFor = ({ id }: ChatMessage): SendAgain | null => {
    const request = failed.get(id);
    const [other] = others;
    if (!request || !reachable || status === 'no-workspace') return null;
    const again = !blocked && status !== 'expired' ? () => void sendAgain(request, null) : null;
    const elsewhere = other ? (others.length > 1 ? onAgents : () => void sendAgain(request, other)) : null;
    if (!again && !elsewhere) return null;
    return { again, elsewhere, elsewhereName: others.length === 1 && other ? AGENT_SERVICES[other] : null, changed: conversationMode(conversation) === 'builder', busy };
  };
  return (message) => ({ step: stepOf(message), choices: message.id === lastTakeover ? choices : [], sendAgain: againFor(message) });
}
