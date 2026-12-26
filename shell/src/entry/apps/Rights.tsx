// The rights an app asks for, which the person ticks one by one.

import { useState } from 'react';
import { t } from '../../i18n/index.ts';
import type { AppScope, AuthorizationView } from '../../server/index.ts';
import { APP_SCOPES } from '../../shared/index.ts';
import { confirmationFor } from '../password-again.tsx';

const SCOPE_TEXT: Record<AppScope, () => string> = {
  'board:read': () => t('Read your tiles and their data, the tiles shared with you, Today and your routines'),
  'board:write': () => t('Change the data of your tiles and Today, and propose routines'),
  'board:assistant': () => t('Send messages to your assistant and read its answers'),
};

const isScope = (value: unknown): value is AppScope => typeof value === 'string' && (APP_SCOPES as readonly string[]).includes(value);

/** What the page keeps of its form across a confirmation through a sign-in: the rights ticked. */
export interface AuthorizeKept {
  scopes: AppScope[];
}

interface Rights {
  /** The rights the page offers: those the app asked for, reading always among them. */
  offered: readonly AppScope[];
  ticked: ReadonlySet<AppScope>;
  tick: (scope: AppScope, on: boolean) => void;
}

/** `asked` is what the app asked for. All of it is ticked at first, or what was ticked before a confirmation. */
export function useRights(asked: Extract<AuthorizationView, { ok: true }>['asked']): Rights {
  const [ticked, setTicked] = useState<ReadonlySet<AppScope>>(() => {
    const kept = confirmationFor<AuthorizeKept>('apps')?.remember.scopes;
    const from = (Array.isArray(kept) ? kept.filter(isScope) : asked).filter((scope) => asked.includes(scope));
    return new Set<AppScope>(['board:read', ...from]);
  });
  const tick = (scope: AppScope, on: boolean) => {
    setTicked((now) => {
      const next = new Set(now);
      if (on) next.add(scope);
      else next.delete(scope);
      next.add('board:read');
      return next;
    });
  };
  return { offered: APP_SCOPES.filter((scope) => scope === 'board:read' || asked.includes(scope)), ticked, tick };
}

/** `warning` is the id of the text that says what allowing them means. */
export function RightsField({ rights: { offered, ticked, tick }, warning, disabled }: { rights: Rights; warning: string; disabled: boolean }) {
  return (
    <fieldset className="authorize-rights" aria-describedby={warning}>
      <legend className="field-label">{t('What it may do')}</legend>
      {offered.map((scope) => (
        <label key={scope} className="authorize-right" data-scope={scope}>
          <input
            type="checkbox"
            checked={ticked.has(scope)}
            // Reading is always among an app's rights: without it, it can do nothing.
            disabled={scope === 'board:read' || disabled}
            onChange={(event) => tick(scope, event.target.checked)}
          />
          <span>
            {SCOPE_TEXT[scope]()}
            {scope === 'board:read' && <span className="authorize-right-note">{t('Always, for every app')}</span>}
            {scope === 'board:assistant' && <span className="authorize-right-note">{t('Your assistant takes a message from the app as yours, and can do more than the app itself.')}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
