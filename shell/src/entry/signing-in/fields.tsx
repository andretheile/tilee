// The name and the handle of a new account.

import { t } from '../../i18n/index.ts';

export function NameField({ value, onChange, autoFocus = false }: { value: string; onChange: (name: string) => void; autoFocus?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">{t('Your name')}</span>
      <input className="input" name="name" autoComplete="name" maxLength={40} required autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="field-hint">{t('People you share with see it. Up to 40 characters, without “@” or brackets.')}</span>
    </label>
  );
}

/** Under the field of the handle; `fixed`: the invitation says which. */
export const HandleHint = ({ fixed }: { fixed: boolean }) => (
  <span className="field-hint">
    {fixed
      ? t('Set by your invitation. Your public name here, in the address of your page and next to everything you share.')
      : t("Your public name here, in the address of your page and next to everything you share. Lowercase letters, digits, - and _. It can't be changed later.")}
  </span>
);
