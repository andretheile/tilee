// Server mode: "Publishing" in the settings. A source
// is a project in a repository of its own that publishes widgets and sites into this account with a
// token that can do that and nothing else. The page makes one (its name, the widgets and sites it may
// publish, whether what it publishes first is placed on the board, and an end), shows its token this
// once and keeps it nowhere (not in the client's state, not in the browser's storage), lists each
// source with when it last published and what, and ends one.

import { useEffect, useId, useState } from 'react';
import { PUBLISH_LIMITS, WIDGET_NAME_PATTERN, type MadeSourceResponse, type PublishSource, type SourcePublish } from '../shared/index.ts';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { CheckIcon, CopyIcon, PlusIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { useUnsaved } from './settings-foot.tsx';

/** What became of a source's last publish, in the page's words. */
const OUTCOMES: Record<string, () => string> = {
  taken: () => t('The workspace took it.'),
  stored: () => t('Its data was stored.'),
  waiting: () => t('It waits for the workspace.'),
  not_yours: () => t('Refused: that name holds something this source did not publish.'),
  workspace_changes: () => t('Not taken: that folder had changes in the workspace that were not committed yet.'),
  too_many_sites: () => t('Refused: the account has as many sites as it may have.'),
  not_woken: () => t('Not taken: the workspace could not be woken.'),
  no_answer: () => t('The workspace did not say in time whether it took it.'),
  lost: () => t('Lost: the server restarted while it was on its way.'),
  invalid: () => t('Not taken: the workspace refused what was sent.'),
  failed: () => t('Not taken: the workspace could not take it.'),
};

function lastText(last: SourcePublish, now: number): string {
  const when = relativeTime(last.at, now);
  if (last.kind === 'data') return t('Last published {when}: the data of {name}.', { when, name: last.name });
  if (last.kind === 'site') return t('Last published {when}: the site {name}, {version}.', { when, name: last.name, version: last.version ?? '' });
  return t('Last published {when}: the tile {name}, {version}.', { when, name: last.name, version: last.version ?? '' });
}

/** The day a source may publish until, as the page shows it. */
function dayText(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return formatDate(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12), { dateStyle: 'medium', timeZone: 'UTC' });
}

/** Names typed with commas or spaces between them. */
function namesOf(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((n) => n.trim()).filter(Boolean))];
}

export function SourcesSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const sources = state.sources;
  const now = useNow(60_000);
  const headId = useId();
  // The token of the source just made: shown once, here, and gone when this part of the page closes.
  const [made, setMade] = useState<MadeSourceResponse | null>(null);
  useEffect(() => {
    void client.loadSources();
  }, [client]);
  if (!sources) return <p className="share-hint settings-body">{t('Loading…')}</p>;
  return (
    <div className="settings-body sources-settings">
      <p className="secret-note">
        {t('A project in a repository of its own, such as a site with its own build, can publish tiles and sites into this account. Each source gets a token that can do that and nothing else: it reads nothing, and it replaces only what it published itself.')}
      </p>
      {made && <TokenOnce made={made} onDone={() => setMade(null)} />}
      <section className="settings-section" aria-labelledby={headId}>
        <h3 className="settings-heading" id={headId}>
          {t('Sources')}
          <span className="settings-value">{t('{used} of {max}', { used: sources.sources.length, max: sources.limits.sourcesPerAccount })}</span>
        </h3>
        {sources.sources.length === 0 ? (
          <p className="field-hint">{t('Nothing may publish here yet.')}</p>
        ) : (
          <ul className="secret-rows source-rows">
            {sources.sources.map((source) => (
              <SourceRow key={source.id} source={source} now={now} client={client} />
            ))}
          </ul>
        )}
      </section>
      {sources.sources.length < sources.limits.sourcesPerAccount && <MakeSource client={client} onMade={setMade} />}
    </div>
  );
}

function TokenOnce({ made, onDone }: { made: MadeSourceResponse; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <section className="settings-section source-token" aria-labelledby={id} data-testid="source-token">
      <h3 className="settings-heading" id={id}>
        {t('The token of {name}', { name: made.source.name })}
      </h3>
      <p className="dialog-notice" role="status">
        {t('It is shown this once. Copy it now and keep it where the project keeps its secrets, such as its pipeline. Whoever has it can publish what this source may publish.')}
      </p>
      <div className="secret-form">
        <input className="input" readOnly value={made.token} aria-label={t('The token of {name}', { name: made.source.name })} onFocus={(event) => event.currentTarget.select()} spellCheck={false} autoComplete="off" />
        <button
          type="button"
          className="button"
          onClick={() => {
            void navigator.clipboard?.writeText(made.token).then(() => setCopied(true), () => setCopied(false));
          }}
        >
          {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />} {copied ? t('Copied') : t('Copy')}
        </button>
        <button type="button" className="button button-primary" onClick={onDone}>
          {t('I have kept it')}
        </button>
      </div>
    </section>
  );
}

function SourceRow({ source, now, client }: { source: PublishSource; now: number; client: BoardClient }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.endSource(source.id);
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return (
    <li className="secret-row source-row" data-name={source.name} data-state={source.ended ? 'ended' : 'active'}>
      <div className="secret-head">
        <code className="secret-name">{source.name}</code>
        {!confirm && (
          <span className="secret-actions">
            <button type="button" className="button button-small button-danger" aria-label={t('End {name}', { name: source.name })} onClick={() => setConfirm(true)}>
              <TrashIcon size={12} /> {t('End')}
            </button>
          </span>
        )}
      </div>
      {source.widgets.length > 0 && <p className="secret-meta">{t('Tiles: {names}', { names: source.widgets.join(', ') })}</p>}
      {source.sites.length > 0 && <p className="secret-meta">{t('Sites: {names}', { names: source.sites.join(', ') })}</p>}
      <p className="secret-meta">
        {source.place ? t('What it publishes for the first time is placed on the board.') : t('What it publishes stays off the board until you place it.')}{' '}
        {source.ended && source.ends
          ? t('Its last day was {day}: it can publish nothing more.', { day: dayText(source.ends) })
          : source.ends
            ? t('It may publish until {day}.', { day: dayText(source.ends) })
            : t('It has no end.')}
      </p>
      <p className="secret-meta" data-testid="source-last" title={source.last ? fullTime(source.last.at) : undefined}>
        {source.last ? `${lastText(source.last, now)} ${(OUTCOMES[source.last.outcome] ?? OUTCOMES.failed!)()}` : t('Nothing published yet.')}
      </p>
      {confirm && (
        <div className="secret-confirm" role="group" aria-label={t('End {name}?', { name: source.name })}>
          <span>{t('End {name}? Its token stops working at once. What it published stays.', { name: source.name })}</span>
          <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => void end()}>
            {busy ? <SpinnerIcon size={12} /> : null} {t('End it')}
          </button>
          <button type="button" className="button button-small" disabled={busy} onClick={() => setConfirm(false)}>
            {t('Keep it')}
          </button>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function MakeSource({ client, onMade }: { client: BoardClient; onMade: (made: MadeSourceResponse) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [widgets, setWidgets] = useState('');
  const [sites, setSites] = useState('');
  const [place, setPlace] = useState(true);
  const [ends, setEnds] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { name: useId(), widgets: useId(), sites: useId(), ends: useId(), hint: useId() };
  useUnsaved(!busy && open && [name, widgets, sites, ends].some((typed) => typed !== ''));
  if (!open) {
    return (
      <section className="settings-section">
        <button type="button" className="button" onClick={() => setOpen(true)}>
          <PlusIcon size={14} /> {t('Make a source')}
        </button>
      </section>
    );
  }
  const widgetNames = namesOf(widgets);
  const siteNames = namesOf(sites);
  const bad = [...widgetNames, ...siteNames].find((n) => !WIDGET_NAME_PATTERN.test(n));
  const problem = (() => {
    if (name && !WIDGET_NAME_PATTERN.test(name)) return t('A name is lowercase letters, digits and hyphens, at most 40 characters.');
    if (bad) return t('“{name}” is no name of a tile or site: lowercase letters, digits and hyphens, at most 40 characters.', { name: bad.slice(0, 40) });
    if (widgetNames.length > PUBLISH_LIMITS.widgetsPerSource) return t('A source may publish at most {n} tiles.', { n: PUBLISH_LIMITS.widgetsPerSource });
    if (siteNames.length > PUBLISH_LIMITS.sitesPerSource) return t('A source may publish at most {n} sites.', { n: PUBLISH_LIMITS.sitesPerSource });
    return null;
  })();
  const ready = !!name && !problem && widgetNames.length + siteNames.length > 0;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const made = await client.makeSource({ name, widgets: widgetNames, sites: siteNames, place, ends: ends || null });
      onMade(made);
      setOpen(false);
      setName('');
      setWidgets('');
      setSites('');
      setEnds('');
      setPlace(true);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-section">
      <h3 className="settings-heading">{t('Make a source')}</h3>
      <form className="secret-add source-add" onSubmit={(event) => void submit(event)} aria-describedby={ids.hint}>
        <label className="field" htmlFor={ids.name}>
          <span className="field-label">{t('Name')}</span>
          {/* i18n-ignore: an example of a name */}
          <input id={ids.name} className="input" value={name} onChange={(e) => setName(e.target.value.trim())} placeholder="budget-repo" maxLength={40} spellCheck={false} autoComplete="off" required />
        </label>
        <label className="field" htmlFor={ids.widgets}>
          <span className="field-label">{t('Tiles it may publish')}</span>
          {/* i18n-ignore: an example of a name */}
          <input id={ids.widgets} className="input" value={widgets} onChange={(e) => setWidgets(e.target.value)} placeholder="balance, measures" spellCheck={false} autoComplete="off" />
        </label>
        <label className="field" htmlFor={ids.sites}>
          <span className="field-label">{t('Sites it may publish')}</span>
          {/* i18n-ignore: an example of a name */}
          <input id={ids.sites} className="input" value={sites} onChange={(e) => setSites(e.target.value)} placeholder="simulator" spellCheck={false} autoComplete="off" />
        </label>
        <label className="page-switch">
          <span className="switch">
            <input type="checkbox" aria-label={t('Place on the board what it publishes for the first time')} checked={place} onChange={(e) => setPlace(e.target.checked)} />
            <span />
          </span>
          <span className="page-switch-text">
            <span className="page-switch-name">{t('Place on the board what it publishes for the first time')}</span>
          </span>
        </label>
        <label className="field" htmlFor={ids.ends}>
          <span className="field-label">{t('Last day it may publish (optional)')}</span>
          <input id={ids.ends} className="input" type="date" value={ends} onChange={(e) => setEnds(e.target.value)} />
        </label>
        <p className="field-hint" id={ids.hint}>
          {t('Names are tile and site names, with commas between them. A source replaces only what it published itself: a name that holds something else stays as it is.')}
        </p>
        {problem && (
          <p className="form-error" role="alert">
            {problem}
          </p>
        )}
        <div className="secret-add-actions">
          <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>
            {t('Cancel')}
          </button>
          <button type="submit" className="button button-primary" disabled={busy || !ready}>
            {busy ? <SpinnerIcon size={14} /> : null} {t('Make the source')}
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
