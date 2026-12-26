import { useState } from 'react';
import { useAction } from '../action.ts';
import { t } from '../i18n/index.ts';
import type { ConfirmReturn } from '../shared/index.ts';
import { useSurroundings } from './surroundings.ts';

/**
 * A form of this folder that asks for the person's password before it does something, or for a confirmation by a sign-in
 * where the account has none. `remember`: what the form keeps across that trip.
 */
export function usePasswordStep(back: ConfirmReturn, remember: () => object) {
  const { usePasswordAgain } = useSurroundings();
  const asked = usePasswordAgain(back, remember);
  const [password, setPassword] = useState('');
  const { busy, error, clear, run } = useAction();
  return {
    typed: password !== '',
    ready: asked.ready(password),
    busy: busy !== null,
    error,
    /** Takes away what was typed and said. */
    clear: () => {
      setPassword('');
      clear();
    },
    /** `step` gets the password; what it does last happens in the moment the form is free again. */
    run: (step: (password: string) => Promise<void>) =>
      void run(async () => {
        try {
          await step(password);
        } catch (failure) {
          asked.refused(failure);
          throw failure;
        }
        asked.done();
        setPassword('');
      }),
    /** The field; `autoFocus` where it came by a press. */
    field: ({ id, autoFocus }: { id?: string; autoFocus?: boolean }) =>
      asked.without ? (
        asked.field
      ) : (
        <label className="field" htmlFor={id}>
          <span className="field-label">{t('Current password')}</span>
          <input
            id={id}
            className="input"
            type="password"
            autoComplete="current-password"
            required
            autoFocus={autoFocus}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
      ),
  };
}

export type PasswordStep = ReturnType<typeof usePasswordStep>;
