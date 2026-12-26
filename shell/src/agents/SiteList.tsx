import { useState } from 'react';
import { useAction } from '../parts/action.ts';
import { WithHint } from '../parts/Hint.tsx';
import { PlusIcon, SpinnerIcon, TrashIcon } from '../parts/icons.tsx';
import { t, tx } from '../i18n/index.ts';
import { levelName } from '../words/internet.ts';
import { setInternet } from './agents.ts';

/** At most this many sites in the list. */
const INTERNET_SITES_MAX = 50;

/** The sites of the level `sites`: host names, a leading `*.` for a host and its subdomains. */
export function SiteList({ sites, used }: { sites: string[]; used: boolean }) {
  const [draft, setDraft] = useState('');
  const { busy, error, clear, run } = useAction();
  const full = sites.length >= INTERNET_SITES_MAX;

  const save = (next: string[]) => run(() => setInternet({ sites: next }));
  const add = async () => {
    // The hub checks the name strictly; the page only takes away what a name never has.
    const site = draft.trim().toLowerCase();
    if (!site) return;
    if (sites.includes(site)) {
      setDraft('');
      return;
    }
    if (await save([...sites, site])) setDraft('');
  };

  return (
    <div className="internet-sites" data-testid="internet-sites">
      <WithHint
        about={t('Your sites')}
        hint={
          <>
            {tx('For “{level}”. A name such as {host} is that host only; {wildcard} is the host and its subdomains. At most {max}.', {
              level: levelName('sites'),
              host: <code>{'example.org'}</code>,
              wildcard: <code>{'*.example.org'}</code>,
              max: INTERNET_SITES_MAX,
            })}
          </>
        }
      >
        <h4 className="settings-heading">{t('Your sites')}</h4>
      </WithHint>
      {used && sites.length === 0 && <p className="field-hint">{t('The list is empty: until you add a site, a run at this level can only search.')}</p>}
      {!used && <p className="field-hint">{t('No level uses the list now.')}</p>}
      {sites.length > 0 && (
        <ul className="internet-site-list" aria-label={t('Your sites')}>
          {sites.map((site) => (
            <li key={site} className="internet-site">
              <code>{site}</code>
              <button type="button" className="icon-button" aria-label={t('Remove {site}', { site })} disabled={busy !== null} onClick={() => void save(sites.filter((s) => s !== site))}>
                <TrashIcon size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="internet-site-add"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <input
          className="input"
          aria-label={t('Add a site')}
          // i18n-ignore: an example of a host name.
          placeholder="example.org"
          spellCheck={false}
          autoCapitalize="none"
          autoComplete="off"
          inputMode="url"
          maxLength={253}
          disabled={full}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            clear();
          }}
        />
        <button type="submit" className="button" disabled={busy !== null || full || !draft.trim()}>
          {busy ? <SpinnerIcon size={13} /> : <PlusIcon size={13} />}
          {t('Add')}
        </button>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
