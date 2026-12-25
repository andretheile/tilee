import { useId } from 'react';
import { SpinnerIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';

/** The field for other words: of one note, or of the whole page. `now`: what stands there by now, where that is not what the person began with. */
export function Edit({ label, text, now, hint, rows, max, busy, onText, onCancel, onSave }: { label: string; text: string; now: string | null; hint: string | null; rows: number; max?: number; busy: boolean; onText: (text: string) => void; onCancel: () => void; onSave: () => void }) {
  const hintId = useId();
  return (
    <form
      className="knows-edit"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      {now !== null && (
        <div className="knows-now">
          <p className="field-hint">{t('What it says now:')}</p>
          <p className="knows-text" dir="auto">
            {now}
          </p>
        </div>
      )}
      <textarea className="input" dir="auto" rows={rows} maxLength={max} value={text} aria-label={label} aria-describedby={hint ? hintId : undefined} autoFocus onChange={(event) => onText(event.target.value)} />
      {hint && (
        <p className="field-hint" id={hintId}>
          {hint}
        </p>
      )}
      <span className="knows-done-actions">
        <button type="button" className="button" disabled={busy} onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button type="submit" className="button button-primary" disabled={busy || text.trim() === ''}>
          {busy && <SpinnerIcon size={12} />} {t('Save')}
        </button>
      </span>
    </form>
  );
}
