// Server mode: a tile whose script runs at the person's connector, at home (`"runsAt"` in its
// widget.json; hub/src/connectors-api.ts). Nothing of it runs there before the person said yes to
// exactly its files, on the board, with an address for each place it wants to reach:
//
// - the yes card, in the place of the tile's page while the tile waits for the yes or its files
//   changed since (a line and a dialog where the tile is small), and in a dialog from the tile's menu
//   ("At home") or from Settings, Connectors once it runs: what runs, its files to read as text, its
//   secrets by name, one field per place, "Allow at home", and taking the yes back;
// - the plain line a tile shows while it runs nowhere for another reason (no connector of that name,
//   it cannot run there as it is, its files have not come yet, the connector is not connected).
//
// Only on the person's own board, never while acting for a page account (Tile.tsx decides). The page
// is read by people without technical knowledge: plain sentences, and "tile" for a widget.

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { TileRunInfo, TileRunResponse } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { sizeText } from '../attachments.ts';
import { CheckIcon, CloseIcon, LockIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { ShownText } from './Take.tsx';

/** Below this width or height of the tile's body, the card is one line and opens in a dialog. */
const COMPACT_WIDTH = 260;
const COMPACT_HEIGHT = 190;

/** The words of an error for the connector's parts of the page, where a code says something else elsewhere. */
export function connectorErrorText(error: unknown): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'acting_for_another':
        return t('A connector is for your own account only: go back to your own board first.');
      case 'too_many_tokens':
        return t('Enough connector tokens were made for this account today. Try again tomorrow.');
      case 'invalid_address':
        return t('That is not an address in a home network. Enter one address such as 192.168.1.20, or a network such as 192.168.1.0/24.');
    }
  }
  return errorSentence(error);
}

/** "every 15 minutes", from a refresh's `every`. */
function everyText(every: string): string {
  const match = /^(\d+)([mhd])$/.exec(every);
  if (!match) return every;
  const n = Number(match[1]);
  if (match[2] === 'm') return t('every {n} minute|every {n} minutes', { n });
  if (match[2] === 'h') return t('every {n} hour|every {n} hours', { n });
  return t('every {n} day|every {n} days', { n });
}

/**
 * Why the tile runs nowhere, as one plain line; null when the card or nothing is to be said. `acting`:
 * the session acts for a page account, which has no connector.
 */
export function tileRunLine(runsAt: TileRunInfo, acting: boolean): string | null {
  const name = runsAt.connector;
  if (acting) return t('This tile’s script runs at a connector, which only a person’s own account has, so it does not run.');
  switch (runsAt.state) {
    case 'no_connector':
      return t('This tile’s script runs at your connector “{name}”, which you do not have yet, so it does not run. Make it in {place}.', { name, place: settingsPlace('connectors') });
    case 'refused':
      return t('This tile’s script cannot run at your connector “{name}” as it is, so it does not run. Ask your agent what keeps it.', { name });
    case 'no_files':
      return t('This tile’s script runs at your connector “{name}”. Your workspace has not sent its files yet; you can allow it once they are here.', { name });
    case 'approved':
      return runsAt.online ? null : t('Your connector “{name}” is not connected, so this tile’s script does not run. The tile shows what it last had.', { name });
    default:
      return null;
  }
}

/** Whether the tile waits for the person's yes: the card shows in the place of its page. */
export function waitsForYes(runsAt: TileRunInfo | undefined): boolean {
  return Boolean(runsAt?.connectorId) && (runsAt?.state === 'waits' || runsAt?.state === 'changed');
}

interface CardProps {
  client: BoardClient;
  runsAt: TileRunInfo;
  /** The widget's name. */
  widget: string;
  title: string;
  /** The person chose to see the tile before saying yes. */
  onNotNow: () => void;
}

/** The yes card in the tile's body: the whole card, or one line and a dialog where the tile is small. */
export function TileRunCard({ client, runsAt, widget, title, onNotNow }: CardProps) {
  const ref = useRef<HTMLElement>(null);
  const headingId = useId();
  const [compact, setCompact] = useState(false);
  const [dialog, setDialog] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current?.parentElement;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setCompact(element.clientWidth < COMPACT_WIDTH || element.clientHeight < COMPACT_HEIGHT);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const heading = runsAt.state === 'changed' ? t('Changed: allow it at home again') : t('Runs at home: waits for your yes');
  if (compact) {
    return (
      <section className="tile-setup tile-setup-compact" ref={ref} aria-labelledby={headingId} data-testid="tile-run" data-state={runsAt.state}>
        <h4 className="tile-setup-count" id={headingId}>
          {heading}
        </h4>
        <button type="button" className="button button-small button-primary tile-setup-open" aria-haspopup="dialog" onClick={() => setDialog(true)}>
          {t('Look and allow')}
        </button>
        {dialog && <TileRunDialog client={client} connectorId={runsAt.connectorId!} connector={runsAt.connector} widget={widget} title={title} onClose={() => setDialog(false)} />}
      </section>
    );
  }
  return (
    <section className="tile-setup tile-run" ref={ref} aria-labelledby={headingId} data-testid="tile-run" data-state={runsAt.state}>
      <h4 className="tile-setup-title" id={headingId}>
        {heading}
      </h4>
      <TileRunBody client={client} connectorId={runsAt.connectorId!} connector={runsAt.connector} widget={widget} />
      <p className="tile-setup-foot">
        <button type="button" className="link-button" onClick={onNotNow} title={t('At home, in the tile’s menu, brings this back.')}>
          {t('Not now')}
        </button>
      </p>
    </section>
  );
}

interface DialogProps {
  client: BoardClient;
  connectorId: string;
  connector: string;
  widget: string;
  title: string;
  onClose: () => void;
}

/** The card in a dialog: from a small tile, the tile's menu, or Settings, Connectors. */
export function TileRunDialog({ client, connectorId, connector, widget, title, onClose }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="dialog tile-setup-dialog" aria-labelledby={id} onClose={onClose} data-testid="tile-run-dialog">
      <div className="dialog-body">
        <header className="dialog-head">
          <h2 id={id}>{t('{title} at home', { title })}</h2>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>
        <div className="tile-setup tile-setup-in-dialog tile-run">
          <TileRunBody client={client} connectorId={connectorId} connector={connector} widget={widget} onWithdrawn={() => ref.current?.close()} />
        </div>
      </div>
    </dialog>
  );
}

interface BodyProps {
  client: BoardClient;
  connectorId: string;
  connector: string;
  widget: string;
  /** The yes was taken back (the dialog closes). */
  onWithdrawn?: () => void;
}

type Outcome = { tone: 'ok' | 'error'; text: string; place?: string } | null;

/** What the person says yes to, read from the hub each time the connector's things change. */
function TileRunBody({ client, connectorId, connector, widget, onWithdrawn }: BodyProps) {
  const stamp = useSyncExternalStore(client.subscribe, () => client.getState().connectorsStamp);
  const now = useNow(60_000);
  const ids = useId();
  const [run, setRun] = useState<TileRunResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [addresses, setAddresses] = useState<Record<string, string>>({});
  /** The fields the person typed in: a load never overwrites them. */
  const [typed, setTyped] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<'allow' | 'withdraw' | null>(null);
  const [asking, setAsking] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    client.connectorTile(connectorId, widget).then(
      (answer) => {
        if (!live) return;
        setRun(answer);
        setLoadError(null);
        setAddresses((now) => {
          const next = { ...now };
          for (const place of answer.reaches) if (!typed.has(place.name)) next[place.name] = answer.approved?.reaches[place.name] ?? '';
          return next;
        });
      },
      (error) => live && setLoadError(connectorErrorText(error)),
    );
    return () => {
      live = false;
    };
    // `typed` is read when an answer comes, and is no reason to ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, connectorId, widget, stamp, reload]);

  if (loadError && !run) {
    return (
      <p className="form-error" role="alert">
        {loadError}
      </p>
    );
  }
  if (!run) return <p className="share-hint">{t('Loading…')}</p>;

  const approved = run.state === 'approved';
  const sameFiles = run.approved !== null && run.approved.digest === run.digest;

  const allow = async () => {
    if (!run.digest || busy) return;
    setBusy('allow');
    setOutcome(null);
    try {
      const reaches = Object.fromEntries(run.reaches.map((place) => [place.name, (addresses[place.name] ?? '').trim()]));
      await client.approveTile(connectorId, widget, run.digest, reaches);
      setTyped(new Set());
      setOutcome({ tone: 'ok', text: approved ? t('The new addresses are kept. The script reaches them from its next run.') : t('Allowed. It runs at your connector from now on.') });
      setReload((n) => n + 1);
    } catch (error) {
      if (error instanceof HubError && error.code === 'digest_changed') setReload((n) => n + 1);
      // The hub names the place whose address it did not take: "plug: …".
      const place = error instanceof HubError && error.code === 'invalid_address' ? run.reaches.find((r) => error.message.startsWith(`${r.name}:`))?.name : undefined;
      setOutcome({ tone: 'error', text: connectorErrorText(error), place });
    } finally {
      setBusy(null);
    }
  };

  const withdraw = async () => {
    setBusy('withdraw');
    setOutcome(null);
    try {
      await client.withdrawTile(connectorId, widget);
      setAsking(false);
      onWithdrawn?.();
    } catch (error) {
      setOutcome({ tone: 'error', text: connectorErrorText(error) });
    } finally {
      setBusy(null);
    }
  };

  const secrets = run.refresh?.secrets ?? [];
  return (
    <>
      <p className="tile-setup-lead">
        {approved
          ? t('This tile’s script runs on your connector “{name}”, in your home network. You allowed it {when}.', { name: connector, when: relativeTime(run.approved!.at, now) })
          : t('This tile’s script runs on your connector “{name}”, in your home network. Nothing of it runs there before you allow it here.', { name: connector })}
      </p>
      {run.state === 'changed' && (
        <p className="dialog-notice" role="status" data-testid="tile-run-changed">
          {t('Its files changed since you allowed it. The script stands still until you allow these files.')}
        </p>
      )}
      {run.state === 'refused' && <p className="first-step-reason">{t('This tile cannot run at a connector as it is. Ask your agent what keeps it.')}</p>}
      {run.refresh && (
        <dl className="job-definition" data-testid="tile-run-command">
          <div>
            <dt>{t('Runs#job')}</dt>
            <dd>
              <code>{run.refresh.command}</code>
            </dd>
          </div>
          <div>
            <dt>{t('How often')}</dt>
            <dd>{everyText(run.refresh.every)}</dd>
          </div>
          <div>
            <dt>{t('Secrets')}</dt>
            <dd>{secrets.length > 0 ? secrets.join(', ') : t('none#secrets')}</dd>
          </div>
        </dl>
      )}

      {run.digest === null ? (
        <p className="first-step-reason">{t('Your workspace has not sent the files of this tile yet. You can allow it once they are here.')}</p>
      ) : (
        <section className="tile-run-files" aria-labelledby={`${ids}-files`}>
          <h5 className="tile-run-heading" id={`${ids}-files`}>
            {t('The files it runs')}
          </h5>
          <p className="field-hint">{t('Read them before you allow it: this is the code that will run in your home network.')}</p>
          {run.files.map((file) => (
            <TileRunFileView key={file.path} file={file} />
          ))}
        </section>
      )}

      {run.digest !== null && run.state !== 'refused' && (
        <form
          className="tile-run-places"
          aria-labelledby={`${ids}-places`}
          onSubmit={(event) => {
            event.preventDefault();
            void allow();
          }}
        >
          {run.reaches.length > 0 && (
            <>
              <h5 className="tile-run-heading" id={`${ids}-places`}>
                {t('What it may reach at home')}
              </h5>
              {run.reaches.map((place) => (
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
                    aria-invalid={outcome?.place === place.name ? true : undefined}
                    disabled={busy !== null}
                    value={addresses[place.name] ?? ''}
                    onChange={(event) => {
                      const value = event.target.value;
                      setAddresses((now) => ({ ...now, [place.name]: value }));
                      setTyped((now) => new Set(now).add(place.name));
                      if (outcome) setOutcome(null);
                    }}
                  />
                </label>
              ))}
              <p className="field-hint">
                <LockIcon size={12} /> {t('The script can reach exactly these addresses and nothing else in your home network.')}
              </p>
            </>
          )}
          {run.reaches.length === 0 && <p className="field-hint">{t('It reaches nothing in your home network.')}</p>}
          <div className="first-step-actions">
            {(!approved || run.reaches.length > 0) && (
              <button type="submit" className="button button-small button-primary" disabled={busy !== null || (approved && sameFiles && typed.size === 0)}>
                {busy === 'allow' ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
                {approved ? t('Keep these addresses') : t('Allow at home')}
              </button>
            )}
          </div>
        </form>
      )}

      {outcome && (
        <p className={outcome.tone === 'ok' ? 'secret-status' : 'form-error'} role={outcome.tone === 'ok' ? 'status' : 'alert'}>
          {outcome.tone === 'ok' && <CheckIcon size={12} />} {outcome.text}
        </p>
      )}

      {run.approved !== null && (
        <div className="tile-run-withdraw">
          {!asking ? (
            <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setAsking(true)} title={fullTime(run.approved.at)}>
              {t('Take back the yes')}
            </button>
          ) : (
            <div className="secret-confirm" role="group" aria-label={t('Take back the yes?')}>
              <p>{t('Take back the yes? Nothing of this tile runs at your connector until you allow it again.')}</p>
              <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void withdraw()}>
                {busy === 'withdraw' ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />} {t('Take it back')}
              </button>
              <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setAsking(false)}>
                {t('Keep it')}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** One file, closed until the person opens it, shown as text with hidden characters made visible. */
function TileRunFileView({ file }: { file: TileRunResponse['files'][number] }) {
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
