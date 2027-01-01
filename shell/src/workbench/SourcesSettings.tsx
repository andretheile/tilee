// "Publishing" in the settings. A source is a project in a repository of its own that publishes tiles and sites into this
// account with a token that can do that and nothing else. The page makes one, shows its token this once and keeps it nowhere
// (not in its state, not in the browser's storage), lists each source with when it last published and what, and ends one.

import { useId, useState } from 'react';
import { useAction } from '../parts/action.ts';
import { CheckIcon, CopyIcon, SpinnerIcon, TrashIcon } from '../parts/icons.tsx';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { fullTime, relativeTime, useNow } from '../parts/hooks.ts';
import { formatDate, t } from '../i18n/index.ts';
import { useLoaded, type MadeSource, type PublishSource } from '../server/index.ts';
import { MakeSource } from './MakeSource.tsx';
import { endSource, sources } from './sources.ts';

/** What became of a source's last publish, in the page's words. */
const OUTCOMES: Record<string, () => string> = {
  taken: () => t('It is on your board now.'),
  stored: () => t('Its data was stored.'),
  waiting: () => t('It waits for your AI.'),
  not_yours: () => t('Refused: that name holds something this source didn’t publish.'),
  workspace_changes: () => t('Not taken: the builder is still working on that tile.'),
  too_many_sites: () => t('Refused: the account has as many sites as it may have.'),
  not_woken: () => t('Not taken: your AI couldn’t be woken.'),
  no_answer: () => t('It isn’t known whether it was taken: there was no answer in time.'),
  lost: () => t('Lost: the server restarted while it was on its way.'),
  invalid: () => t('Not taken: what was sent was refused.'),
  failed: () => t('Not taken: it couldn’t be stored.'),
};

function lastText(last: NonNullable<PublishSource['last']>, now: number): string {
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

export function SourcesSettings() {
  const { value } = useLoaded(sources);
  // The token of the source just made: shown once, here, and gone when this part of the page closes.
  const [made, setMade] = useState<MadeSource | null>(null);
  if (!value) return <LoadingRows />;
  return (
    <div className="settings-body sources-settings">
      {made && <TokenOnce made={made} onDone={() => setMade(null)} />}
      {value.sources.length === 0 ? (
        <p className="share-hint">{t('No project publishes here yet.')}</p>
      ) : (
        <ul className="secret-rows source-rows" aria-label={t('Sources')}>
          {value.sources.map((source) => (
            <SourceRow key={source.id} source={source} />
          ))}
        </ul>
      )}
      {value.sources.length < value.limits.sourcesPerAccount && <MakeSource onMade={setMade} />}
    </div>
  );
}

function TokenOnce({ made, onDone }: { made: MadeSource; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <section className="settings-section source-token" aria-labelledby={id} data-testid="source-token">
      <h3 className="settings-heading" id={id}>
        {t('The key of {name}', { name: made.source.name })}
      </h3>
      <p className="dialog-notice" role="status">
        {t('You only see it this once. Copy it now and keep it where the project keeps its keys, such as its pipeline. Anyone who has it can publish what this source may publish.')}
      </p>
      <div className="secret-form">
        <input className="input" readOnly value={made.token} aria-label={t('The key of {name}', { name: made.source.name })} onFocus={(event) => event.currentTarget.select()} spellCheck={false} autoComplete="off" />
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

function SourceRow({ source }: { source: PublishSource }) {
  const now = useNow(60_000);
  const [confirm, setConfirm] = useState(false);
  const { busy, error, run } = useAction();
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
      {source.ends && (
        <p className="secret-meta">
          {source.ended ? t('Its last day was {day}: it can publish nothing more.', { day: dayText(source.ends) }) : t('It may publish until {day}.', { day: dayText(source.ends) })}
        </p>
      )}
      <p className="secret-meta" data-testid="source-last" title={source.last ? fullTime(source.last.at) : undefined}>
        {source.last ? `${lastText(source.last, now)} ${(OUTCOMES[source.last.outcome] ?? OUTCOMES.failed!)()}` : t('Nothing published yet.')}
      </p>
      {confirm && (
        <div className="secret-confirm" role="group" aria-label={t('End {name}?', { name: source.name })}>
          <span>{t('End {name}? Its key stops working at once. What it published stays.', { name: source.name })}</span>
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void run(() => endSource(source.id))}>
            {busy !== null && <SpinnerIcon size={12} />} {t('End it')}
          </button>
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setConfirm(false)}>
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
