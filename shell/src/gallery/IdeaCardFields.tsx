import { t } from '../i18n/index.ts';
import { halfGerman, nameFits, type CardText, type WordsText } from './idea-card.ts';

const NAME_MAX = 40;
const TITLE_MAX = 80;
const DESCRIPTION_MAX = 500;
/** The most characters of a name to be credited by. */
export const CREDIT_MAX = 60;

/** The title and the description of a card in English and in German. */
export function WordsFields({ value, onChange, titleMax }: { value: WordsText; onChange: (change: Partial<WordsText>) => void; titleMax: number }) {
  const set = (field: keyof WordsText) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ [field]: event.target.value });
  return (
    <>
      <label className="field">
        <span className="field-label">{t('Title')}</span>
        <input className="input" value={value.enTitle} maxLength={titleMax} onChange={set('enTitle')} />
      </label>
      <label className="field">
        <span className="field-label">{t('Title in German (optional)')}</span>
        <input className="input" value={value.deTitle} maxLength={titleMax} onChange={set('deTitle')} />
      </label>
      {/* A text area's name is its label alone, not its text as well. */}
      <label className="field">
        <span className="field-label">{t('Description')}</span>
        <textarea className="input" aria-label={t('Description')} value={value.enDescription} maxLength={DESCRIPTION_MAX} rows={3} onChange={set('enDescription')} />
      </label>
      <label className="field">
        <span className="field-label">{t('Description in German (optional)')}</span>
        <textarea className="input" aria-label={t('Description in German (optional)')} value={value.deDescription} maxLength={DESCRIPTION_MAX} rows={3} onChange={set('deDescription')} />
      </label>
      {halfGerman(value) && <small className="field-hint copy-fields-wide">{t('In German it needs both, a title and a description, or neither.')}</small>}
    </>
  );
}

/** The fields of an idea's card: its name (`nameFixed` once the gallery took it), the credit, and the texts in English and German. */
export function IdeaCardFields({ value, onChange, nameFixed }: { value: CardText; onChange: (next: CardText) => void; nameFixed: boolean }) {
  const set = (field: 'name' | 'credit') => (event: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [field]: event.target.value });
  return (
    <>
      <div className="copy-fields">
        <label className="field">
          <span className="field-label">{t('Name of the idea')}</span>
          <input className="input" value={value.name} maxLength={NAME_MAX} spellCheck={false} readOnly={nameFixed} onChange={set('name')} aria-invalid={!nameFits(value.name)} />
          <small className="field-hint">{nameFixed ? t('The gallery has the idea under this name, so it stays.') : t('Its folder in the gallery: lowercase letters, digits and hyphens.')}</small>
        </label>
        <label className="field">
          <span className="field-label">{t('Credit me as (optional)')}</span>
          <input className="input" value={value.credit} maxLength={CREDIT_MAX} placeholder={t('Your name, or leave it empty')} onChange={set('credit')} />
          <small className="field-hint">{t('Exactly as you type it, or no name at all. Nothing else of you goes with the idea: not your handle, your address or this server’s.')}</small>
        </label>
        <WordsFields value={value} onChange={(change) => onChange({ ...value, ...change })} titleMax={TITLE_MAX} />
      </div>
      <small className="field-hint" data-testid="contribute-english-hint">
        {t('The title and description are in English: everyone who looks at the gallery reads this card. They start as your tile’s own, which may be in another language.')}
      </small>
    </>
  );
}
