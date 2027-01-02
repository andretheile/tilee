import { useState } from 'react';
import { copyText } from './copy.ts';
import { CheckIcon, CopyIcon } from './icons.tsx';
import { t } from '../i18n/index.ts';

/** A line to copy, with its button. `says` is what the button says; without it "Copy", and `label` tells it apart for whoever hears the page. */
export function CopyField({ value, label, says }: { value: string; label: string; says?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="secret-form">
      <input className="input" readOnly value={value} aria-label={label} onFocus={(event) => event.currentTarget.select()} spellCheck={false} autoComplete="off" />
      <button
        type="button"
        className="button"
        aria-label={says === undefined ? t('Copy {what}', { what: label }) : undefined}
        onClick={() => {
          void copyText(value).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />} {copied ? t('Copied') : (says ?? t('Copy'))}
      </button>
    </div>
  );
}
