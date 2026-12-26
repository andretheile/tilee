// What the person says yes to before a tile's script runs at their connector: what runs, its files to read as text, its keys
// by name, an address for each place it wants to reach, "Allow at home", and taking the yes back. The page is read by people
// without technical knowledge: plain sentences, and "tile" for a widget.

import { useId, useState } from 'react';
import { useAction } from '../action.ts';
import { CheckIcon, LockIcon, SpinnerIcon, TrashIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { sizeText } from '../i18n/sizes.ts';
import { ShownText } from '../parts/ShownText.tsx';
import { HubError } from '../request.ts';
import type { TileRun } from '../server/index.ts';
import { allowTile, takeBackTile } from './connectors.ts';
import { everyText, reasonText, useAsked } from './tile-run.ts';

/** A tile at a connector. */
export interface AtHome {
  connectorId: string;
  /** Its name. */
  connector: string;
  tile: string;
}

interface BodyProps extends AtHome {
  /** The yes was taken back. */
  onTakenBack?: () => void;
}

export function TileRunBody({ connectorId, connector, tile, onTakenBack }: BodyProps) {
  const asked = useAsked(connectorId, tile);
  const { busy, error, clear, run: act } = useAction();
  const [done, setDone] = useState<'allowed' | 'addresses' | null>(null);
  /** The place whose address the hub did not take. */
  const [refused, setRefused] = useState<unknown>(null);
  const { run } = asked;
  if (asked.error && !run) {
    return (
      <p className="form-error" role="alert">
        {asked.error}
      </p>
    );
  }
  if (!run) return <LoadingRows />;

  const allow = async (digest: string) => {
    setDone(null);
    setRefused(null);
    try {
      await allowTile(connectorId, tile, digest, Object.fromEntries(Object.entries(asked.addresses).map(([place, address]) => [place, address.trim()])));
    } catch (failure) {
      if (failure instanceof HubError && failure.code === 'digest_changed') asked.again(false);
      if (failure instanceof HubError && failure.code === 'invalid_home_address') setRefused(failure.details.place);
      throw failure;
    }
    setDone(run.state === 'approved' ? 'addresses' : 'allowed');
    asked.again(true);
  };
  const takeBack = async () => {
    setDone(null);
    setRefused(null);
    await takeBackTile(connectorId, tile);
    onTakenBack?.();
  };
  return (
    <>
      <About run={run} connector={connector} />
      {run.digest === null ? (
        <p className="first-step-reason">{t('The files of this tile have not arrived yet. You can allow it once they are here.')}</p>
      ) : (
        <Files files={run.files} />
      )}
      {run.digest !== null && run.state !== 'refused' && (
        <Places
          run={run}
          addresses={asked.addresses}
          refused={refused}
          busy={busy}
          // The addresses that are allowed already, for these files.
          same={run.state === 'approved' && run.approved?.digest === run.digest && !asked.typed}
          onType={(place, address) => {
            asked.type(place, address);
            setDone(null);
            setRefused(null);
            clear();
          }}
          onAllow={() => void act(() => allow(run.digest!), 'allow')}
        />
      )}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : (
        done && (
          <p className="secret-status" role="status">
            <CheckIcon size={12} /> {done === 'addresses' ? t('The new addresses are kept. The script reaches them from its next run.') : t('Allowed. It runs at your connector from now on.')}
          </p>
        )
      )}
      {run.approved !== null && <TakeBack at={run.approved.at} busy={busy} onTakeBack={() => act(takeBack, 'withdraw')} />}
    </>
  );
}

/** Where the yes stands, and what runs. */
function About({ run: { state, approved, reason, refresh }, connector: name }: { run: TileRun; connector: string }) {
  const now = useNow(60_000);
  return (
    <>
      <p className="tile-setup-lead">
        {state === 'approved'
          ? t('This tile’s script runs on your connector “{name}”, in your home network. You allowed it {when}.', { name, when: relativeTime(approved!.at, now) })
          : t('This tile’s script runs on your connector “{name}”, in your home network. Nothing of it runs there before you allow it here.', { name })}
      </p>
      {state === 'changed' && (
        <p className="dialog-notice" role="status" data-testid="tile-run-changed">
          {t('Its files changed since you allowed it. The script stands still until you allow these files.')}
        </p>
      )}
      {state === 'refused' && reason && <p className="first-step-reason">{t('This tile’s script does not run: {reason}', { reason: reasonText(reason) })}</p>}
      {refresh && (
        <dl className="job-definition" data-testid="tile-run-command">
          <div>
            <dt>{t('Runs#job')}</dt>
            <dd>
              <code>{refresh.command}</code>
            </dd>
          </div>
          <div>
            <dt>{t('How often')}</dt>
            <dd>{everyText(refresh.every)}</dd>
          </div>
          <div>
            <dt>{t('Keys and passwords')}</dt>
            <dd>{refresh.secrets.length > 0 ? refresh.secrets.join(', ') : t('none#keys')}</dd>
          </div>
        </dl>
      )}
    </>
  );
}

function Files({ files }: Pick<TileRun, 'files'>) {
  const id = useId();
  return (
    <section className="tile-run-files" aria-labelledby={id}>
      <h5 className="tile-run-heading" id={id}>
        {t('The files it runs')}
      </h5>
      <p className="field-hint">{t('Read them before you allow it: this is the code that will run in your home network.')}</p>
      {files.map((file) => (
        <OneFile key={file.path} file={file} />
      ))}
    </section>
  );
}

/** One file, closed until the person opens it, shown as text with hidden characters made visible. */
function OneFile({ file }: { file: TileRun['files'][number] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="code-file" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-path={file.path}>
      <summary className="code-file-name">
        <code>{file.path}</code>
        <span className="code-file-size">{sizeText(file.bytes)}</span>
      </summary>
      {open &&
        (file.text === null ? (
          <p className="field-hint tile-run-binary">{t('This file is not text, so it cannot be shown here.')}</p>
        ) : (
          <pre className="code-file-text" tabIndex={0} aria-label={file.path}>
            <ShownText text={file.text} />
          </pre>
        ))}
    </details>
  );
}

interface PlacesProps {
  run: TileRun;
  addresses: Record<string, string>;
  refused: unknown;
  busy: string | null;
  /** There is nothing new to say yes to. */
  same: boolean;
  onType: (place: string, address: string) => void;
  onAllow: () => void;
}

/** An address for each place that the script may reach, and the yes. */
function Places({ run: { reaches, state }, addresses, refused, busy, same, onType, onAllow }: PlacesProps) {
  const id = useId();
  const approved = state === 'approved';
  return (
    <form
      className="tile-run-places"
      aria-labelledby={id}
      onSubmit={(event) => {
        event.preventDefault();
        onAllow();
      }}
    >
      {reaches.length > 0 ? (
        <>
          <h5 className="tile-run-heading" id={id}>
            {t('What it may reach at home')}
          </h5>
          {reaches.map((place) => (
            <label key={place.name} className="field">
              <span className="field-label">{place.label}</span>
              <input
                className="input"
                name={place.name}
                // i18n-ignore: an example of an address, which is the same in every language.
                placeholder="192.168.1.20"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={64}
                required
                aria-invalid={refused === place.name ? true : undefined}
                disabled={busy !== null}
                value={addresses[place.name] ?? ''}
                onChange={(event) => onType(place.name, event.target.value)}
              />
            </label>
          ))}
          <p className="field-hint">
            <LockIcon size={12} /> {t('The script can reach exactly these addresses and nothing else in your home network.')}
          </p>
        </>
      ) : (
        <p className="field-hint">{t('It reaches nothing in your home network.')}</p>
      )}
      <div className="first-step-actions">
        {(!approved || reaches.length > 0) && (
          <button type="submit" className="button button-small button-primary" disabled={busy !== null || same}>
            {busy === 'allow' ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
            {approved ? t('Keep these addresses') : t('Allow at home')}
          </button>
        )}
      </div>
    </form>
  );
}

function TakeBack({ at, busy, onTakeBack }: { at: string; busy: string | null; onTakeBack: () => Promise<boolean> }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="tile-run-withdraw">
      {!asking ? (
        <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setAsking(true)} title={fullTime(at)}>
          {t('Take back the yes')}
        </button>
      ) : (
        <div className="secret-confirm" role="group" aria-label={t('Take back the yes?')}>
          <p>{t('Take back the yes? Nothing of this tile runs at your connector until you allow it again.')}</p>
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void onTakeBack().then((gone) => gone && setAsking(false))}>
            {busy === 'withdraw' ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />} {t('Take it back')}
          </button>
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setAsking(false)}>
            {t('Keep it')}
          </button>
        </div>
      )}
    </div>
  );
}
