// The name and the handle of a new account, and what making one is called: with boards it is theirs that a person makes.

import { t } from '../../i18n/index.ts';
import { hasBoards } from '../../parts/has-boards.ts';

/** Over the form, and on its button. */
export const createYours = (): string => (hasBoards ? t('Create your board') : t('Create your account'));
export const createMine = (): string => (hasBoards ? t('Create my board') : t('Create my account'));

export function NameField({ value, onChange, autoFocus = false }: { value: string; onChange: (name: string) => void; autoFocus?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">{t('Your name')}</span>
      <input className="input" name="name" autoComplete="name" maxLength={40} required autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function aboutHandle(fixed: boolean): string {
  if (fixed) return t('Set by your invitation. You sign in with it.');
  return hasBoards
    ? t('Everyone can see it. You can’t change it later.')
    : t('You sign in with it. You can’t change it later.');
}

/** Under the field of the handle; `fixed`: the invitation says which. */
export const HandleHint = ({ fixed }: { fixed: boolean }) => <span className="field-hint">{aboutHandle(fixed)}</span>;
