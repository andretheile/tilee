// A question to other people that an assistant or a routine prepared (crates/sharing/src/asks). Nobody has been
// asked: the card under the answer shows the whole question and everyone it would go to by name, and only
// its button sends it. "Change" opens the window that asks, filled in with it.
//
// The text and the answers were written by an assistant, which may have read them somewhere: shown as text
// and nothing else.

import { useState } from 'react';
import { ASK_DAYS, type PreparedAsk } from '../shared/index.ts';
import { useAction } from '../action.ts';
import { changeText, needText, outcomeText } from '../ask-words.ts';
import { preparedStops, useAsks } from '../asks.ts';
import type { BoardClient } from '../client.ts';
import { useNowUntil } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { AsksDialog, AskWindow, personNote } from './AskOthers.tsx';
import { CheckIcon, CloseIcon, HelpIcon, PencilIcon, SpinnerIcon, WarningIcon } from './icons.tsx';

/** The window that asks with a prepared question in it, wherever it is opened from; its earlier questions take its place. */
export function PreparedAskWindow({ prepared, client, onClose }: { prepared: PreparedAsk; client: BoardClient; onClose: () => void }) {
  const [listed, setListed] = useState(false);
  const earlier = useAsks(client, prepared.ref).length;
  if (listed) return <AsksDialog client={client} dataKey={prepared.ref} title={prepared.title} onClose={onClose} />;
  return <AskWindow client={client} dataKey={prepared.ref} title={prepared.title} start={{ from: 'prepared', prepared }} earlier={earlier} onEarlier={() => setListed(true)} onClose={onClose} />;
}

/** Under the answer of the run that prepared it; once it is sent, what came of it. */
export function PreparedAskCard({ prepared, client }: { prepared: PreparedAsk; client: BoardClient }) {
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState<'change' | 'answers' | null>(null);
  const now = useNowUntil(prepared.until ? [Date.parse(prepared.until)] : []);
  const asked = useAsks(client, prepared.ref).find((ask) => ask.id === prepared.ask);
  if (prepared.ask !== null) {
    if (!asked) return null;
    return (
      <div className="routine-proposal prepared-ask" data-state="allowed" data-prepared={prepared.id}>
        <p className="routine-proposal-head">
          <CheckIcon size={12} />
          <span>
            {asked.ending === null ? t('You asked {names}: {text}', { names: (asked.people ?? []).map((person) => person.name).join(', '), text: asked.text }) : outcomeText(asked)}{' '}
            <button type="button" className="link-button" onClick={() => setOpen('answers')}>
              {t('See the answers')}
            </button>
          </span>
        </p>
        {open === 'answers' && <AsksDialog client={client} dataKey={prepared.ref} title={prepared.title} onClose={() => setOpen(null)} />}
      </div>
    );
  }
  const can = prepared.people.filter((person) => !person.not);
  const cannot = prepared.people.filter((person) => person.not);
  const stops = preparedStops(prepared, now);
  const yes = prepared.answers[0]!;
  return (
    <div className="routine-proposal prepared-ask" data-state="waiting" data-prepared={prepared.id} data-testid="prepared-ask" role="group" aria-label={t('A question ready to send: {text}', { text: prepared.text })}>
      <p className="routine-proposal-head">
        <HelpIcon size={13} />
        <span>
          <strong>{prepared.text}</strong>
          <br />
          {t('Nobody has been asked yet.')}
        </span>
      </p>
      <dl className="routine-proposal-what">
        <dt>{t('Goes to')}</dt>
        <dd data-testid="prepared-ask-people">
          {can.map((person) => person.name).join(', ')}
          {cannot.map((person) => (
            <span key={person.id} className="prepared-ask-more">
              {person.name}: {personNote(person)}
            </span>
          ))}
        </dd>
        <dt>{t('The answers')}</dt>
        <dd>{prepared.answers.join(', ')}</dd>
        <dt>{t('Settled when')}</dt>
        <dd>
          {needText(prepared.need, yes)}.{' '}
          {prepared.until === null
            ? t('Without a time it ends after {n} days.', { n: ASK_DAYS })
            : t('Ends {until}.', { until: formatDate(prepared.until, { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) })}
        </dd>
        <dt>{t('Tile#ask')}</dt>
        <dd>
          {t('“{text}”', { text: prepared.title })}
          {prepared.change && <span className="prepared-ask-more">{changeText(prepared.change, yes)}</span>}
        </dd>
      </dl>
      {stops && (
        <p className="routine-proposal-internet">
          <WarningIcon size={13} />
          <span>{stops === 'time' ? t('Its time is over. Press Change to give it another.') : t('None of them can be asked now.')}</span>
        </p>
      )}
      <div className="routine-proposal-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null || stops !== null} onClick={() => void run(() => client.sendPrepared(prepared.id, can.map((person) => person.id)), 'send')}>
          {busy === 'send' ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
          {can.length === 0 ? t('Ask') : t('Ask {n} person|Ask {n} people', { n: can.length })}
        </button>
        <button type="button" className="button button-small" disabled={busy !== null} aria-haspopup="dialog" onClick={() => setOpen('change')}>
          <PencilIcon size={12} />
          {t('Change#ask')}
        </button>
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(() => client.dropPrepared(prepared.id), 'no')}>
          {busy === 'no' ? <SpinnerIcon size={12} /> : <CloseIcon size={12} />}
          {t('No')}
        </button>
      </div>
      {error && (
        <p className="form-error routine-error" role="alert">
          {error}
        </p>
      )}
      {open === 'change' && <PreparedAskWindow prepared={prepared} client={client} onClose={() => setOpen(null)} />}
    </div>
  );
}
