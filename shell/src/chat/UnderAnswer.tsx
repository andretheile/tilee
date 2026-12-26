// Everything under one message: the cards about what its run did, and under the newest answer the next steps.

import { PlusIcon } from '../components/icons.tsx';
import { session } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import type { ChatMessage } from '../server/index.ts';
import { isLastWith } from './answers.ts';
import { cardsInOrder, ChangedOffer, MergedTile, type OfAnswer } from './cards.ts';

interface CardsProps extends OfAnswer {
  /** It is the last message of its run. */
  isLastOfRun: boolean;
}

export function Cards({ isLastOfRun, ...of }: CardsProps) {
  const { message, titleOf } = of;
  const { run, role } = message;
  return cardsInOrder().map(({ OfRun, OfAnswer }, i) => (OfRun ? run && isLastOfRun && <OfRun key={i} run={run} titleOf={titleOf} /> : OfAnswer && role === 'agent' && <OfAnswer key={i} {...of} />));
}

interface NextProps {
  message: ChatMessage;
  messages: readonly ChatMessage[];
  titleOf: (tile: string) => string;
  /** Nothing newer was said, and no message is on its way or running. */
  isNewest: boolean;
  /** The conversation has grown long. */
  isLong: boolean;
  /** The chat takes no message now. */
  blocked: boolean;
  onSend: (text: string) => void;
  onBeginAnew: () => void;
}

/** The next steps: the page's own first, then what the AI suggests; last, a new conversation. */
export function NextSteps({ message, messages, titleOf, isNewest, isLong, blocked, onSend, onBeginAnew }: NextProps) {
  const { noBuilder } = session.use();
  const changed = noBuilder ? [] : (message.changedOffered ?? []).filter((name) => isLastWith(messages, message, (of) => of.changedOffered, name));
  const merged = noBuilder ? [] : (message.merged ?? []).filter((name) => isLastWith(messages, message, (of) => of.merged, name));
  const next = (isNewest && message.next) || [];
  const saysLong = isNewest && isLong;
  if (changed.length === 0 && merged.length === 0 && next.length === 0 && !saysLong) return null;
  return (
    <div className="chat-next" role="group" aria-label={t('Next steps')} data-run={message.run}>
      {changed.map((name) => (
        <ChangedOffer key={name} name={name} title={titleOf(name)} at={message.at} />
      ))}
      {merged.map((name) => (
        <MergedTile key={name} name={name} title={titleOf(name)} />
      ))}
      {next.map((text) => (
        // Exactly this text goes as the person's message: shown as text, never as markup.
        <button key={text} type="button" className="chat-suggest" data-testid="next-step" disabled={blocked} onClick={() => onSend(text)}>
          {text}
        </button>
      ))}
      {saysLong && (
        <div className="chat-next-hint" data-testid="long-hint">
          <p className="chat-next-note">{t('This conversation has grown long, so each step takes the builder longer. A new one starts fresh; earlier messages stay here.')}</p>
          <button type="button" className="chat-suggest" onClick={onBeginAnew}>
            <PlusIcon size={13} /> {t('New conversation')}
          </button>
        </div>
      )}
    </div>
  );
}
