// Server mode: the settings of the person's public page: whether it shows, what it says about them, and who may find it.

import { useEffect, useId, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { loadPage } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { ask, kept, type PageChosen, type PageSettings, useKept } from '../server/index.ts';
import { LoadingRows } from '../components/Skeleton.tsx';
import { CheckIcon, ExternalIcon, SpinnerIcon } from '../components/icons.tsx';
import { SwitchRow } from '../components/SwitchRow.tsx';
import { useUnsaved } from '../components/settings-foot.tsx';

const ABOUT_MAX = 160;
/** What is left of a field is said from here on: before, nobody has to count. */
const FEW_LEFT = 20;

const pageSettings = kept('GET /api/me/page');

/** `picture`: the board has a picture for its background, which the page can show too. */
export function PageSettingsPanel({ picture }: { picture: boolean }) {
  // What the user just chose shows at once, until the hub has answered.
  const [chosen, setChosen] = useState<PageChosen>({});
  const known = useKept(pageSettings).value;
  const settings = known ? { ...known, ...chosen } : null;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void pageSettings.load();
  }, []);
  if (!settings) return <LoadingRows />;
  /** Whether it is saved. `key`: what the person changed. */
  const save = async (key: string, patch: PageChosen): Promise<boolean> => {
    setBusy(key);
    setError(null);
    if (key !== 'about') setChosen(patch);
    try {
      const now = await ask('PUT /api/me/page', { body: patch });
      pageSettings.change(() => now);
      return true;
    } catch (failure) {
      setError(errorSentence(failure));
      return false;
    } finally {
      setChosen({});
      setBusy(null);
    }
  };
  /** A switch of the page's. */
  const row = (key: 'enabled' | 'indexing' | 'background' | 'listed') => ({ checked: settings[key], disabled: busy !== null, onChange: (on: boolean) => void save(key, { [key]: on }) });
  return (
    <div className="settings-body page-settings">
      <Shown settings={settings} row={row('enabled')} />
      <AboutLine about={settings.about} busy={busy} onSave={(about) => save('about', { about })} />
      <section className="settings-section page-options">
        <SwitchRow label={t('Search engines may index it')} {...row('indexing')} />
        {picture && <SwitchRow label={t('Show my background picture')} {...row('background')} />}
        {settings.explore && <SwitchRow label={t('List it on Explore')} hint={t('Explore lists the pages of this server whose owners chose so.')} {...row('listed')} />}
      </section>
      {settings.enabled && (
        <div className="page-actions">
          <button type="button" className="button" onClick={() => loadPage(settings.url)}>
            <ExternalIcon size={13} /> {t('Open your page')}
          </button>
          <button type="button" className="button" onClick={() => loadPage('/?arrange=page')}>
            {t('Arrange the page')}
          </button>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Whether the page shows, and its address. */
function Shown({ settings, row }: { settings: PageSettings; row: { checked: boolean; disabled: boolean; onChange: (on: boolean) => void } }) {
  const address = settings.url.replace(/^https?:\/\//, '');
  if (settings.unavailable) {
    return (
      <p className="dialog-notice" role="status">
        {tx('Your handle, {address}, is a path of this board, so your account cannot have a page there. Everything else works as before.', { address: <code>{address}</code> })}
      </p>
    );
  }
  return (
    <section className="settings-section">
      <SwitchRow
        label={t('Show my page')}
        hint={t('Who sees what is decided per tile, in its share dialog: tiles “On my page” for everyone, and more for the people on your lists who are signed in.')}
        note={settings.enabled ? undefined : t('Your handle and your name become public.')}
        {...row}
      />
      {settings.enabled && (
        <a
          className="page-address"
          href={settings.url}
          onClick={(event) => {
            event.preventDefault();
            loadPage(settings.url);
          }}
        >
          {address}
        </a>
      )}
    </section>
  );
}

/** The line about the person, which is saved with its own button. `busy`: what is being saved. */
function AboutLine({ about, busy, onSave }: { about: string; busy: string | null; onSave: (about: string) => Promise<boolean> }) {
  const id = useId();
  const [typed, setTyped] = useState<string | null>(null);
  useUnsaved(busy !== 'about' && typed !== null && typed !== about);
  const shown = typed ?? about;
  const left = ABOUT_MAX - [...shown].length;
  return (
    <section className="settings-section">
      <h3 className="settings-heading">
        <label htmlFor={id}>{t('A line about you')}</label>
        {left <= FEW_LEFT && <span className="settings-value">{t('{n} character left|{n} characters left', { n: left })}</span>}
      </h3>
      <form
        className="page-about"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave(shown).then((saved) => saved && setTyped(null));
        }}
      >
        <input id={id} className="input" maxLength={ABOUT_MAX} placeholder={t('Shown under your name')} value={shown} onChange={(event) => setTyped(event.target.value)} />
        <button type="submit" className="button" disabled={busy !== null || typed === null || typed === about}>
          {busy === 'about' ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
          {t('Save')}
        </button>
      </form>
    </section>
  );
}
