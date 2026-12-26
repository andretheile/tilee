import { useId, useState } from 'react';
import { SpinnerIcon } from '../components/icons.tsx';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import type { AssistantWish } from '../server/index.ts';
import { setWish } from './hub.ts';
import type { SetKey } from './pages.ts';

/** Characters of a person's own words on how an assistant should be, as the hub takes them. */
const WISH_MAX = 1000;

/** The person's own words on how the assistant should be. */
export function WishField({ set, saved, labelled, onSaved }: { set: SetKey; saved: string; labelled: string; onSaved: (wishes: AssistantWish[]) => void }) {
  const [text, setText] = useState(saved);
  const [phase, setPhase] = useState<'edit' | 'saving' | 'saved'>('edit');
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();
  const changed = text.trim() !== saved.trim();
  const save = async () => {
    setPhase('saving');
    setError(null);
    try {
      const wishes = await setWish(set, text);
      onSaved(wishes);
      setText(wishes.find((w) => w.set === set)?.text ?? '');
      setPhase('saved');
    } catch (failure) {
      setPhase('edit');
      setError(errorSentence(failure));
    }
  };
  return (
    <form
      className="knows-wish"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <textarea
        className="input"
        dir="auto"
        rows={3}
        maxLength={WISH_MAX}
        value={text}
        aria-labelledby={labelled}
        aria-describedby={hintId}
        data-testid="knows-wish"
        onChange={(event) => {
          setText(event.target.value);
          setPhase('edit');
        }}
      />
      <div className="knows-wish-foot">
        <p className="field-hint" id={hintId}>
          {t('In your own words, for example: be stricter with me. It minds this in how it talks and what it looks at. It may not do more because of it.')}
        </p>
        <button type="submit" className="button button-primary" disabled={!changed || phase === 'saving'}>
          {phase === 'saving' && <SpinnerIcon size={12} />} {phase === 'saved' && !changed ? t('Saved') : t('Save')}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
