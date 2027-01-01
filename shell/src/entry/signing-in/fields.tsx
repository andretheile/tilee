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
      <span className="field-hint">{hasBoards ? t('People you share with see it. Up to 40 characters, without “@” or brackets.') : t('Up to 40 characters, without “@” or brackets.')}</span>
    </label>
  );
}

function aboutHandle(fixed: boolean): string {
  if (!hasBoards) return fixed ? t('Set by your invitation. You sign in with it.') : t("You sign in with it. Lowercase letters, digits, - and _. It can't be changed later.");
  return fixed
    ? t('Set by your invitation. Your public name here, in the address of your page and next to everything you share.')
    : t("Your public name here, in the address of your page and next to everything you share. Lowercase letters, digits, - and _. It can't be changed later.");
}

/** Under the field of the handle; `fixed`: the invitation says which. */
export const HandleHint = ({ fixed }: { fixed: boolean }) => <span className="field-hint">{aboutHandle(fixed)}</span>;
