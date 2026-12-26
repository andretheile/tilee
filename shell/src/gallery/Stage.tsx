import { CheckIcon, SpinnerIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';

export type StageState = 'done' | 'open' | 'waits' | 'later';

interface Props {
  n: number;
  stage: 'copy' | 'server' | 'everyone';
  state: StageState;
  title: string;
  /** When it was done, in words. */
  at?: string | null;
  children?: React.ReactNode;
}

/** One stage on a copy's way to others: its number, or a tick once done; its name, and what it holds while it is open. */
export function Stage({ n, stage, state, title, at, children }: Props) {
  return (
    <li className="copy-stage" data-stage={stage} data-state={state} aria-current={state === 'open' || state === 'waits' ? 'step' : undefined}>
      <span className="copy-stage-mark" aria-hidden="true">
        {state === 'done' ? <CheckIcon size={12} /> : n}
      </span>
      <div className="copy-stage-body">
        <p className="copy-stage-title">
          <span>{title}</span>
          {state === 'done' && <span className="sr-only"> {t('(done)')}</span>}
          {at && <span className="copy-stage-time">{at}</span>}
        </p>
        {children}
      </div>
    </li>
  );
}

/** That the builder is at it, and what it does. */
export const BuilderWorks = ({ children }: { children: string }) => (
  <p className="copy-working" role="status">
    <SpinnerIcon size={12} /> {children}
  </p>
);

/** Why something did not go, where it was pressed. */
export const Failed = ({ children }: { children: string | null }) =>
  children && (
    <p className="form-error" role="alert">
      {children}
    </p>
  );
