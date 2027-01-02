// The card of a change that waits for the person's yes: what each thing is now and what it would be, with
// "Change" and "No". A run's change of the settings shows as one (chat/AskedSettings.tsx), and a change of a
// routine that they allowed (day/RoutineProposal.tsx). The values are shown as text, never as markup.

import { useAction } from './action.ts';
import { errorSentence } from '../server/index.ts';
import { t } from '../i18n/index.ts';
import { SpinnerIcon } from './icons.tsx';
import { useWithoutOwnCss } from './own-css.ts';

export interface ChangeRow {
  key: string;
  label: string;
  before: string;
  after: string;
  /** Text of many lines, which stands whole under its label, now and then. */
  long?: boolean;
}

interface Props {
  /** What the card is, for whoever hears the page, and over its rows where `head` is not given. */
  name: string;
  head?: React.ReactNode;
  rows: readonly ChangeRow[];
  /** Why it cannot be done any more; null while it can. */
  blocked?: string | null;
  onChange: () => Promise<void>;
  onRefuse: () => Promise<void>;
  sentence?: (failure: unknown) => string;
  data?: Record<`data-${string}`, string>;
}

export function ChangeCard({ name, head, rows, blocked = null, onChange, onRefuse, sentence = errorSentence, data }: Props) {
  const { busy, error, run } = useAction(sentence);
  useWithoutOwnCss();
  return (
    <div className="routine-proposal change-card" data-state="waiting" role="group" aria-label={name} {...data}>
      {head && (
        <p className="routine-proposal-head">
          <span>{head}</span>
        </p>
      )}
      <dl className="change-rows">
        {rows.map((row) => (
          <div key={row.key} data-field={row.key}>
            <dt>{row.label}</dt>
            {row.long ? (
              <dd>
                <pre className="routine-proposal-prompt routine-change-before">{row.before}</pre>
                <pre className="routine-proposal-prompt">{row.after}</pre>
              </dd>
            ) : (
              <dd>
                <span className="routine-change-before">{row.before}</span> → <strong className="routine-change-after">{row.after}</strong>
              </dd>
            )}
          </div>
        ))}
      </dl>
      {blocked && <p>{blocked}</p>}
      <div className="routine-proposal-actions">
        <button type="button" className="button button-small button-primary" disabled={busy !== null || blocked !== null} onClick={() => void run(onChange, 'change')}>
          {busy === 'change' && <SpinnerIcon size={12} />}
          {t('Change')}
        </button>
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void run(onRefuse, 'no')}>
          {busy === 'no' && <SpinnerIcon size={12} />}
          {t('No')}
        </button>
      </div>
      {error && (
        <p className="form-error routine-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
