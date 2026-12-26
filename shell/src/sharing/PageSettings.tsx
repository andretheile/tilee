// Server mode: the settings of the person's public page: whether it shows, what it says about them, and who may find it.

import { useEffect, useId, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { loadPage } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { ask, kept, type PageChosen, useKept } from '../server/index.ts';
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
  const [about, setAbout] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = { about: useId() };
  useEffect(() => {
    void pageSettings.load();
  }, []);
  useUnsaved(busy !== 'about' && about !== null && about !== settings?.about);
  if (!settings) return <LoadingRows />;
  const shown = about ?? settings.about;
  const left = ABOUT_MAX - [...shown].length;
  const save = async (key: string, patch: PageChosen) => {
    setBusy(key);
    setError(null);
    if (key !== 'about') setChosen(patch);
    try {
      const now = await ask('PUT /api/me/page', { body: patch });
      pageSettings.change(() => now);
      if (key === 'about') setAbout(null);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setChosen({});
      setBusy(null);
    }
  };
  const address = settings.url.replace(/^https?:\/\//, '');
  return (
    <div className="settings-body page-settings">
      {settings.unavailable ? (
        <p className="dialog-notice" role="status">
          {tx('Your handle, {address}, is a path of this board, so your account cannot have a page there. Everything else works as before.', { address: <code>{address}</code> })}
        </p>
      ) : (
        <section className="settings-section">
          <SwitchRow
            label={t('Show my page')}
            hint={t('Who sees what is decided per tile, in its share dialog: tiles “On my page” for everyone, and more for the people on your lists who are signed in.')}
            note={settings.enabled ? undefined : t('Your handle and your name become public.')}
            checked={settings.enabled}
            disabled={busy !== null}
            onChange={(on) => void save('enabled', { enabled: on })}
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
      )}

      <section className="settings-section">
        <h3 className="settings-heading">
          <label htmlFor={ids.about}>{t('A line about you')}</label>
          {left <= FEW_LEFT && <span className="settings-value">{t('{n} character left|{n} characters left', { n: left })}</span>}
        </h3>
        <form
          className="page-about"
          onSubmit={(event) => {
            event.preventDefault();
            void save('about', { about: shown });
          }}
        >
          <input
            id={ids.about}
            className="input"
            maxLength={ABOUT_MAX}
            placeholder={t('Shown under your name')}
            value={shown}
            onChange={(event) => setAbout(event.target.value)}
          />
          <button type="submit" className="button" disabled={busy !== null || about === null || about === settings.about}>
            {busy === 'about' ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
            {t('Save')}
          </button>
        </form>
      </section>

      <section className="settings-section page-options">
        <SwitchRow label={t('Search engines may index it')} checked={settings.indexing} disabled={busy !== null} onChange={(on) => void save('indexing', { indexing: on })} />
        {picture && <SwitchRow label={t('Show my background picture')} checked={settings.background} disabled={busy !== null} onChange={(on) => void save('background', { background: on })} />}
        {settings.explore && (
          <SwitchRow
            label={t('List it on Explore')}
            hint={t('Explore lists the pages of this server whose owners chose so.')}
            checked={settings.listed}
            disabled={busy !== null}
            onChange={(on) => void save('listed', { listed: on })}
          />
        )}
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
