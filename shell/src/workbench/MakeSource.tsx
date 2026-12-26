// The form of a new source: its name, the tiles and sites it may publish, whether what it publishes first is placed on the
// board, and an end.

import { useId, useState, type InputHTMLAttributes } from 'react';
import { useAction } from '../action.ts';
import { WithHint } from '../components/Hint.tsx';
import { PlusIcon, SpinnerIcon } from '../components/icons.tsx';
import { useUnsaved } from '../components/settings-foot.tsx';
import { SwitchRow } from '../components/SwitchRow.tsx';
import { t } from '../i18n/index.ts';
import type { MadeSource } from '../server/index.ts';
import { WIDGET_NAME_PATTERN } from '../shared/index.ts';
import { makeSource } from './sources.ts';

/** A source may publish so many tiles and so many sites. */
const PUBLISH_LIMITS = { widgetsPerSource: 20, sitesPerSource: 5 } as const;

/** Names typed with commas or spaces between them. */
const namesOf = (text: string): string[] => [...new Set(text.split(/[\s,]+/).filter(Boolean))];

const EMPTY = { name: '', widgets: '', sites: '', place: true, ends: '' };
type Typed = typeof EMPTY;

/** Why what is typed cannot be sent, in a sentence. */
function problemOf(name: string, widgets: string[], sites: string[]): string | null {
  if (name && !WIDGET_NAME_PATTERN.test(name)) return t('A name is lowercase letters, digits and hyphens, at most 40 characters.');
  const bad = [...widgets, ...sites].find((each) => !WIDGET_NAME_PATTERN.test(each));
  if (bad) return t('“{name}” is no name of a tile or site: lowercase letters, digits and hyphens, at most 40 characters.', { name: bad.slice(0, 40) });
  if (widgets.length > PUBLISH_LIMITS.widgetsPerSource) return t('A source may publish at most {n} tiles.', { n: PUBLISH_LIMITS.widgetsPerSource });
  if (sites.length > PUBLISH_LIMITS.sitesPerSource) return t('A source may publish at most {n} sites.', { n: PUBLISH_LIMITS.sitesPerSource });
  return null;
}

/** The button that opens the form; what is typed stays while it is closed. */
export function MakeSource({ onMade }: { onMade: (made: MadeSource) => void }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(EMPTY);
  if (!open) {
    return (
      <section className="settings-section">
        <button type="button" className="button" onClick={() => setOpen(true)}>
          <PlusIcon size={14} /> {t('New source')}
        </button>
      </section>
    );
  }
  return (
    <SourceForm
      typed={typed}
      onType={(more) => setTyped((now) => ({ ...now, ...more }))}
      onMade={(made) => {
        onMade(made);
        setTyped(EMPTY);
        setOpen(false);
      }}
      onCancel={() => setOpen(false)}
    />
  );
}

function SourceForm({ typed, onType, onMade, onCancel }: { typed: Typed; onType: (more: Partial<Typed>) => void; onMade: (made: MadeSource) => void; onCancel: () => void }) {
  const { busy, error, run } = useAction();
  const { name, place, ends } = typed;
  const widgets = namesOf(typed.widgets);
  const sites = namesOf(typed.sites);
  const problem = problemOf(name, widgets, sites);
  const ready = name !== '' && problem === null && widgets.length + sites.length > 0;
  useUnsaved(busy === null && [name, typed.widgets, typed.sites, ends].some((text) => text !== ''));
  return (
    <section className="settings-section">
      <WithHint about={t('New source')} hint={t('Names are tile and site names, with commas between them. A source replaces only what it published itself: a name that holds something else stays as it is.')}>
        <h3 className="settings-heading">{t('New source')}</h3>
      </WithHint>
      <form
        className="secret-add source-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void run(async () => onMade(await makeSource({ name, widgets, sites, place, ends: ends || undefined })));
        }}
      >
        {/* i18n-ignore: an example of a name */}
        <Field label={t('Name')} value={name} onType={(text) => onType({ name: text.trim() })} placeholder="budget-repo" maxLength={40} required />
        {/* i18n-ignore: an example of a name */}
        <Field label={t('Tiles it may publish')} value={typed.widgets} onType={(text) => onType({ widgets: text })} placeholder="balance, measures" />
        {/* i18n-ignore: an example of a name */}
        <Field label={t('Sites it may publish')} value={typed.sites} onType={(text) => onType({ sites: text })} placeholder="simulator" />
        <SwitchRow label={t('Place on the board what it publishes for the first time')} checked={place} onChange={(on) => onType({ place: on })} />
        <Field label={t('Last day it may publish (optional)')} type="date" value={ends} onType={(text) => onType({ ends: text })} />
        {problem && (
          <p className="form-error" role="alert">
            {problem}
          </p>
        )}
        <div className="secret-add-actions">
          <button type="button" className="button" disabled={busy !== null} onClick={onCancel}>
            {t('Cancel')}
          </button>
          <button type="submit" className="button button-primary" disabled={busy !== null || !ready}>
            {busy !== null && <SpinnerIcon size={14} />} {t('Create source')}
          </button>
        </div>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function Field({ label, onType, ...input }: { label: string; onType: (text: string) => void } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <label className="field" htmlFor={id}>
      <span className="field-label">{label}</span>
      <input id={id} className="input" spellCheck={false} autoComplete="off" {...input} onChange={(event) => onType(event.target.value)} />
    </label>
  );
}
