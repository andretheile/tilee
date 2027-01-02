import { useId } from 'react';
import { t } from '../i18n/index.ts';
import { GROUP_TITLE_MAX } from '../rules/board-rules.ts';

/** A folder's name in a field: 1 to 60 characters, said under the field when it is none. */
export function FolderNameField({ value, onChange, label, optional = false }: { value: string; onChange: (value: string) => void; label: string; optional?: boolean }) {
  const hint = useId();
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input className="input" name="folder-name" autoFocus required={!optional} maxLength={GROUP_TITLE_MAX * 2} aria-describedby={hint} value={value} onChange={(event) => onChange(event.target.value)} />
      <span className="field-hint" id={hint}>
        {optional ? t('Up to {max} characters. Without a name, the folder is named after its cover tile.', { max: GROUP_TITLE_MAX }) : t('1 to {max} characters.', { max: GROUP_TITLE_MAX })}
      </span>
    </label>
  );
}
