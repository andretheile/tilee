// What a project of packages is for, in the person's words. It goes to the gallery for everyone with the project's folder,
// so it is asked for only where the folder goes along with the tile.

import { useEffect, useState } from 'react';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import type { ContributionRequest, ContributionStanding, EntryProjectView, LibraryEntryFull } from '../server/index.ts';
import { GALLERY_PROJECT_PURPOSE_MAX } from '../shared/index.ts';
import { contributionStanding } from './proposals.ts';

type Lang = 'en' | 'de';

interface Purpose {
  /** Whether the person says what it is for; not before the gallery's side is known. */
  asked: boolean;
  /** It has what it needs to be proposed. */
  ready: boolean;
  typed: Record<Lang, string>;
  type: (lang: Lang, text: string) => void;
  fault: { lang: Lang; text: string } | null;
  /** What goes with the idea. */
  body: Pick<ContributionRequest, 'purpose'>;
  /** The person proposes once more. */
  clear: () => void;
  /** Says at its field what the hub had against it; false when the refusal is about something else. */
  refused: (failure: unknown) => boolean;
}

export function usePurpose({ id, project }: LibraryEntryFull): Purpose {
  const [standing, setStanding] = useState<ContributionStanding['project'] | 'loading' | 'unknown'>(project ? 'loading' : null);
  const [typed, setTyped] = useState<Record<Lang, string>>({ en: project?.purpose ?? '', de: '' });
  /** The hub asked for it although the page thought only the tile goes (the gallery changed meanwhile). */
  const [wanted, setWanted] = useState(false);
  const [fault, setFault] = useState<Purpose['fault']>(null);

  useEffect(() => {
    if (!project) return;
    let current = true;
    contributionStanding(id).then(
      ({ project: beside }) => {
        if (!current) return;
        setStanding(beside);
        // The gallery's purpose of its project, which this makes a new version of.
        if (beside?.gallery) setTyped({ en: beside.gallery.en, de: beside.gallery.de ?? '' });
      },
      // Not known: the fields are shown, and the hub uses them only when the project goes along.
      () => current && setStanding('unknown'),
    );
    return () => {
      current = false;
    };
  }, [id, project]);

  const asked = project !== undefined && standing !== 'loading' && (wanted || standing === 'unknown' || (standing !== null && standing.kind !== 'there'));
  const en = typed.en.trim();
  const de = typed.de.trim();
  return {
    asked,
    ready: standing !== 'loading' && (!asked || en !== ''),
    typed,
    type: (lang, text) => setTyped((now) => ({ ...now, [lang]: text })),
    fault,
    body: asked ? { purpose: { en, ...(de ? { de } : {}) } } : {},
    clear: () => setFault(null),
    refused: (failure) => {
      if (!(failure instanceof HubError) || (failure.code !== 'purpose_required' && failure.code !== 'invalid_purpose')) return false;
      setWanted(true);
      setFault(
        failure.code === 'purpose_required'
          ? { lang: 'en', text: t('Say in English what the project is for.') }
          : { lang: failure.details.field === 'de' ? 'de' : 'en', text: t('At most {n} characters, and none that do not show or that change the direction of text.', { n: GALLERY_PROJECT_PURPOSE_MAX }) },
      );
      return true;
    },
  };
}

export function PurposeFields({ purpose, project: { name } }: { purpose: Purpose; project: EntryProjectView }) {
  return (
    <div className="copy-fields" data-testid="contribute-purpose">
      <PurposeField
        purpose={purpose}
        lang="en"
        label={t('What the project {name} is for, in English', { name })}
        hint={t('In English: everyone who takes this tile reads it before they say yes to the project. The project’s own sentence may be in another language.')}
      />
      <PurposeField purpose={purpose} lang="de" label={t('What the project {name} is for, in German (optional)', { name })} />
    </div>
  );
}

function PurposeField({ purpose: { typed, type, fault }, lang, label, hint }: { purpose: Purpose; lang: Lang; label: string; hint?: string }) {
  const wrong = fault?.lang === lang || (lang === 'en' && typed.en.trim() === '');
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <textarea className="input" aria-label={label} value={typed[lang]} maxLength={GALLERY_PROJECT_PURPOSE_MAX} rows={2} aria-invalid={wrong} onChange={(event) => type(lang, event.target.value)} />
      {hint && <small className="field-hint">{hint}</small>}
      {fault?.lang === lang && (
        <small className="form-error" role="alert">
          {fault.text}
        </small>
      )}
    </label>
  );
}
