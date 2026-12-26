// "Tidy notes", the routine that looks for what the person could decide about their notes, offered once the notes are many.
// It changes none of them itself.

import { useEffect, useId, useRef, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { SpinnerIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { ask, kept, useKept, type RoutineInput } from '../server/index.ts';
import { settingsPlace } from '../words/settings-place.ts';
import { ROUTINE_DAY_MAX } from '../shared/index.ts';
import { changeNotes } from './hub.ts';

const ROUTINES = kept('GET /api/routines');

/** "Tidy notes" as the offer makes it: once a month from today's day on, and only what is new told. */
function tidyRoutine(): RoutineInput {
  return {
    title: t('Tidy notes'),
    prompt: t('Look through what you noted and suggest what I could tidy.'),
    schedule: { kind: 'monthly', day: Math.min(new Date().getDate(), ROUTINE_DAY_MAX), time: '10:00' },
    quiet: true,
    tidies: true,
  };
}

/** The offer of "Tidy notes" (`offer`: offersTidying), as long as no routine of the person's does it. What was answered stays to be read. */
export function TidyOffer({ offer }: { offer: boolean }) {
  const heading = useId();
  const box = useRef<HTMLElement>(null);
  const [said, setSaid] = useState<{ yes: string } | 'no' | 'runs' | null>(null);
  const { busy, error, run } = useAction();
  const routines = useKept(ROUTINES).value;
  const known = routines !== null;
  useEffect(() => {
    if (offer && !known) void ROUTINES.load();
  }, [offer, known]);
  // While it is being set up the routine is there already: the box stays, and the focus with it.
  if (said === null && busy === null && (!offer || !routines || routines.routines.some((routine) => routine.tidies))) return null;
  const act = (work: () => Promise<NonNullable<typeof said>>) =>
    run(async () => {
      setSaid(await work());
      window.requestAnimationFrame(() => box.current?.focus({ preventScroll: true }));
    });
  const place = settingsPlace('routines');
  return (
    <section className="tidy-offer" ref={box} tabIndex={-1} aria-labelledby={heading} data-testid="tidy-offer">
      <h4 id={heading}>{t('Tidy notes once a month?')}</h4>
      <p className="field-hint" role={said === null ? undefined : 'status'}>
        {said === null
          ? t('Your assistant has many pages by now. Once a month it can look for notes that disagree, that are over or that stand there twice. It changes nothing: what it finds waits for you under “To check”.')
          : said === 'no'
            ? t('You are not asked again. You can still add such a routine in {place}.', { place })
            : said === 'runs'
              ? t('It is looking through your notes. What it finds stands under “To check” when it is done.')
              : t('It looks through your notes every month from now on. You can change that in {place}.', { place })}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <span className="knows-done-actions">
        {said === null && (
          <>
            <button type="button" className="button button-small button-primary" disabled={busy !== null} onClick={() => void act(async () => ({ yes: (await ask('POST /api/routines', { body: tidyRoutine() })).id }))}>
              {busy && <SpinnerIcon size={12} />} {t('Yes, once a month')}
            </button>
            <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void act(async () => (await changeNotes(null, { do: 'no-offer' }), 'no'))}>
              {t('No, thanks')}
            </button>
          </>
        )}
        {typeof said === 'object' && said !== null && (
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => void act(async () => (await ask('POST /api/routines/{id}/run', { id: said.yes }), 'runs'))}>
            {busy && <SpinnerIcon size={12} />} {t('Look now')}
          </button>
        )}
      </span>
    </section>
  );
}
