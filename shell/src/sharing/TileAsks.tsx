// The questions at the top of a tile: one that waits for this person, with its answers as buttons, one line for those they
// asked or answered, which opens all of the tile's, and one for a question that is prepared for them and not sent.

import { useCallback, useState } from 'react';
import { useAction } from '../action.ts';
import { Facts } from '../components/Facts.tsx';
import { ChevronIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import type { Ask } from '../server/index.ts';
import { AskAnswers, askedNote } from './AskAnswers.tsx';
import { AsksDialog } from './AsksDialog.tsx';
import { answerAsk, useAsks, usePreparedAsks, waitsForMe, type AskStart } from './asks.ts';
import { AskWindow } from './AskWindow.tsx';
import { StopAsksDialog } from './StopAsksDialog.tsx';

interface TileAsksProps {
  /** The tile as this person's board names it. */
  dataKey: string;
  title: string;
  /** The window that asks is open, with what it began with; the tile's menu and its page open it. */
  asking: AskStart | null;
  onAsking: (start: AskStart | null) => void;
}

/** Under the tile's bar: the question that waits for this person, a line for the others, and the windows. */
export function TileAsks({ dataKey, title, asking, onAsking }: TileAsksProps) {
  const asks = useAsks(dataKey);
  const prepared = usePreparedAsks(dataKey);
  const [listed, setListed] = useState(false);
  const [stopping, setStopping] = useState<Ask | null>(null);
  const { busy, error, run } = useAction();
  const open = asks.filter((ask) => ask.ending === null);
  const waiting = open.filter(waitsForMe);
  const first = waiting[0];
  const others = open.filter((ask) => !waitsForMe(ask));
  const closeList = useCallback(() => setListed(false), []);
  const offer = asking?.from === 'tile' && asking.offered ? asking : null;
  return (
    <>
      {offer && (
        <div className="tile-ask-offer" role="status">
          <button
            type="button"
            className="tile-ask-line"
            aria-haspopup="dialog"
            onClick={(event) => {
              // The line goes; the tile's menu button has the keyboard again when the window closes.
              event.currentTarget.closest('article')?.querySelector<HTMLElement>('.tile-menu-button')?.focus({ preventScroll: true });
              onAsking({ ...offer, offered: false });
            }}
            data-testid="tile-ask-offer"
          >
            <span className="tile-ask-line-text">{t('This tile has a question for the others')}</span>
            <ChevronIcon size={12} />
          </button>
        </div>
      )}
      {first && (
        <section className="tile-ask" aria-label={t('A question for you')} data-ask={first.id} data-testid="tile-ask">
          <p className="tile-ask-who">
            <Facts of={[t('{name} asks', { name: first.asker }), waiting.length > 1 && t('{n} more after this|{n} more after this', { n: waiting.length - 1 })]} />
          </p>
          <p className="tile-ask-text">{first.text}</p>
          <AskAnswers ask={first} disabled={busy !== null} busy={busy} onAnswer={(answer) => void run(() => answerAsk(first.id, answer), `answer:${answer}`)} />
          <p className="tile-ask-note">
            {askedNote(first)}{' '}
            <button type="button" className="link-button" onClick={() => setStopping(first)}>
              {t('No more questions…')}
            </button>
          </p>
        </section>
      )}
      {prepared[0] && (
        <button type="button" className="tile-ask-line" aria-haspopup="dialog" onClick={() => onAsking({ from: 'prepared', prepared: prepared[0]! })} data-testid="tile-ask-prepared">
          <span className="tile-ask-line-text">{t('A question ready to send: {text}', { text: prepared[0].text })}</span>
          <ChevronIcon size={12} />
        </button>
      )}
      {others.length > 0 && (
        <button type="button" className="tile-ask-line" aria-haspopup="dialog" onClick={() => setListed(true)} data-testid="tile-ask-line">
          <span className="tile-ask-line-text">{others.length === 1 ? lineText(others[0]!) : t('{n} open question|{n} open questions', { n: others.length })}</span>
          <ChevronIcon size={12} />
        </button>
      )}
      {error && (
        <p className="form-error tile-ask-error" role="alert">
          {error}
        </p>
      )}
      {asking && !offer && <AskWindow key={asking.from === 'ask' ? asking.ask.id : asking.from === 'prepared' ? asking.prepared.id : asking.from} dataKey={dataKey} title={title} start={asking} earlier={asks.length} onEarlier={() => (onAsking(null), setListed(true))} onClose={() => onAsking(null)} />}
      {listed && (
        <AsksDialog
         
          dataKey={dataKey}
          title={title}
          onAskAnew={(ask) => {
            setListed(false);
            onAsking({ from: 'ask', ask });
          }}
          onClose={closeList}
        />
      )}
      {stopping && <StopAsksDialog ask={stopping} onClose={() => setStopping(null)} />}
    </>
  );
}

/** One open question in a line: what the person answered, or how many did. */
function lineText(ask: Ask): string {
  if (ask.mine && ask.mine.answer !== null) return t('You said “{answer}”: {text}', { answer: ask.answers[ask.mine.answer] ?? '', text: ask.text });
  return t('{n} of {asked} answered: {text}', { n: ask.counts.reduce((sum, n) => sum + n, 0), asked: ask.asked, text: ask.text });
}
