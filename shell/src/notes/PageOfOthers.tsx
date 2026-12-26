import { useId, useState, type ReactNode } from 'react';
import { useAction } from '../parts/action.ts';
import { SpinnerIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import type { AccountUser } from '../server/index.ts';
import { useOthersNotes } from './from-others.ts';
import { changeNotes } from './hub.ts';
import { NoNotesDialog } from './NotesOfDialog.tsx';
import type { KnownPage } from './pages.ts';
import { TheirPage } from './TheirPages.tsx';

/**
 * A page of somebody's among the person's own, beside the picture (PageBeside.tsx): with all it is linked with
 * (`links`), and the way to say that it is the same as one of the person's `own` pages. That is a note on
 * the own page, seen by nobody else; the two stay two.
 */
export function PageOfOthers({ owner, page: id, links, own, linked, whose }: { owner: AccountUser; page: string; links: ReactNode; own: readonly KnownPage[]; linked: readonly string[]; whose: (page: KnownPage) => string | null }) {
  const { now } = useOthersNotes();
  const [no, setNo] = useState(false);
  const [asking, setAsking] = useState(false);
  const [same, setSame] = useState('');
  const { busy, error, run } = useAction();
  const field = useId();
  const pages = now?.from.find((one) => one.owner.handle === owner.handle)?.pages ?? [];
  const page = pages.find((one) => one.id === id);
  if (!page) return <p className="field-hint">{t('Nothing is shown to you here now.')}</p>;
  const left = own.filter((one) => !linked.includes(one.key));
  const chosen = left.find((one) => one.key === same);
  return (
    <div className="knows-page" data-testid="their-page">
      <TheirPage page={page} pages={pages} onOpen={() => {}} links={false} />
      {links}
      {asking ? (
        <form
          className="knows-edit"
          onSubmit={(event) => {
            event.preventDefault();
            if (!chosen || busy !== null) return;
            void run(() => changeNotes(chosen.set, { do: 'link', path: chosen.path, text: t('This is the same as a page that {owner} shows me.', { owner: `@${owner.handle}` }), to: `@${owner.handle}/${page.id}`, why: t('the same') }), 'same').then((done) => done && setAsking(false));
          }}
        >
          <label htmlFor={field}>{t('Which of your pages is the same?')}</label>
          <select className="input" id={field} value={chosen ? same : ''} autoFocus onChange={(event) => setSame(event.target.value)}>
            <option value="" disabled>
              {t('Choose a page')}
            </option>
            {left.map((one) => (
              <option key={one.key} value={one.key}>
                {whose(one) ? `${one.title} (${whose(one)})` : one.title}
              </option>
            ))}
          </select>
          <p className="field-hint">{t('A line then leads from one to the other, and only you see it. Each page stays as it is.')}</p>
          <span className="knows-done-actions">
            <button type="button" className="button" onClick={() => setAsking(false)}>
              {t('Cancel')}
            </button>
            <button type="submit" className="button button-primary" disabled={!chosen} aria-busy={busy !== null || undefined}>
              {busy !== null && <SpinnerIcon size={12} />} {t('Link them')}
            </button>
          </span>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </form>
      ) : (
        <div className="knows-page-foot">
          {left.length > 0 && (
            <button type="button" className="button button-small" onClick={() => setAsking(true)}>
              {t('The same as a page of mine…')}
            </button>
          )}
          <button type="button" className="button button-small" onClick={() => setNo(true)}>
            {t('No longer show me…')}
          </button>
        </div>
      )}
      <p className="field-hint">{t('Only to look. {name} decides what stands here.', { name: owner.name })}</p>
      {no && <NoNotesDialog owner={owner} onClose={() => setNo(false)} />}
    </div>
  );
}
