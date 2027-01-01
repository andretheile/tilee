// The question before something that cannot be undone: it says in words what happens, in a row of its own under what was
// pressed, so that a second press on the same spot does nothing.

import { useState } from 'react';
import { t } from '../i18n/index.ts';
import { SpinnerIcon } from './icons.tsx';

interface Props {
  /** The question in short, for a screen reader. */
  about: string;
  /** What is asked, and what happens then. */
  children: React.ReactNode;
  /** The button that does it. */
  yes: string;
  /** The one that keeps everything as it is. */
  no?: string;
  /** It is being done. */
  busy: boolean;
  /** Nothing can be pressed now: it is being done, or something else beside it. */
  waits?: boolean;
  onYes: () => void;
  onNo: () => void;
}

/** The focus begins at the button that keeps everything, and goes back to where it was with the answer. */
export function AskFirst({ about, children, yes, no = t('Keep it'), busy, waits = busy, onYes, onNo }: Props) {
  const [from] = useState(() => document.activeElement);
  const answer = (does: () => void) => () => {
    if (from instanceof HTMLElement) from.focus();
    does();
  };
  return (
    <div className="secret-confirm" role="group" aria-label={about}>
      <p>{children}</p>
      <button type="button" className="button button-small button-danger" disabled={waits} onClick={answer(onYes)}>
        {busy && <SpinnerIcon size={12} />} {yes}
      </button>
      <button type="button" className="button button-small" disabled={waits} autoFocus onClick={answer(onNo)}>
        {no}
      </button>
    </div>
  );
}
