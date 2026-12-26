// What was typed in the settings and is not saved: whatever would leave it asks first, at the window's foot.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SettingsShell } from '../components/settings-foot.tsx';
import { t } from '../i18n/index.ts';

interface Unsaved {
  /** What the forms of an entry have of the window (components/settings-foot.tsx). */
  shell: SettingsShell;
  /** Where a form puts its buttons. */
  setFoot: (foot: HTMLElement | null) => void;
  /** Does it at once, or asks first where something typed would be lost. */
  leave: (go: () => void) => void;
  /** What was asked for and waits for the person's word; null for nothing. */
  asked: { discard: () => void; keep: () => void } | null;
}

export function useUnsavedForms(): Unsaved {
  const forms = useRef(new Set<string>());
  const [question, setQuestion] = useState<{ go: () => void; from: Element | null } | null>(null);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const mark = useCallback((id: string, on: boolean) => {
    if (on) forms.current.add(id);
    else forms.current.delete(id);
    if (forms.current.size === 0) setQuestion(null);
  }, []);
  return {
    shell: useMemo(() => ({ foot, mark }), [foot, mark]),
    setFoot,
    leave: (go) => {
      if (forms.current.size === 0) go();
      else setQuestion({ go, from: document.activeElement });
    },
    asked: question && {
      discard: question.go,
      keep: () => {
        if (question.from instanceof HTMLElement && question.from.isConnected) question.from.focus();
        setQuestion(null);
      },
    },
  };
}

/** Asks before something typed is left, in the place of the form's own buttons. */
export function UnsavedQuestion({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  return (
    <footer className="dialog-foot" data-testid="settings-unsaved">
      <p role="alert">{t('Discard your changes?')}</p>
      <button type="button" className="button button-danger" onClick={onDiscard}>
        {t('Discard')}
      </button>
      <button type="button" className="button" ref={keep} onClick={onKeep}>
        {t('Keep editing')}
      </button>
    </footer>
  );
}
