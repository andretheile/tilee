// One connector in the settings: connected or not, its tiles, a new token, and removing it.

import { useId, useState } from 'react';
import { littleLeft } from '../components/Hint.tsx';
import { KeyIcon, SpinnerIcon, TrashIcon } from '../components/icons.tsx';
import { confirmationFor } from '../components/SignIns.tsx';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import type { Connector, ConnectorToken } from '../server/index.ts';
import { newConnectorToken, removeConnector } from './connectors.ts';
import { usePasswordStep } from './password-step.tsx';
import { reasonText } from './tile-run.ts';
import { TileRunDialog } from './TileRunCard.tsx';

type Tile = Connector['tiles'][number];

/** What the connectors keep of a form across a confirmation: the new connector's name, or a connector's open step. */
export interface Remembered {
  make: string;
  connector: string;
  asking: Asking;
}

type Asking = 'token' | 'remove';

function statusText({ online, since, lastSeen }: Connector, now: number): string {
  if (online) return since ? t('Connected since {when}', { when: relativeTime(since, now) }) : t('Connected');
  return lastSeen ? t('Not connected, last seen {when}', { when: relativeTime(lastSeen, now) }) : t('Not connected yet');
}

export function ConnectorView({ connector, maxTiles, onToken }: { connector: Connector; maxTiles: number; onToken: (made: ConnectorToken) => void }) {
  const { id, name, online, lastSeen, tiles, hasToken } = connector;
  const now = useNow(30_000);
  const ids = { head: useId(), tiles: useId() };
  const [open, setOpen] = useState<Tile | null>(null);
  return (
    <section className="settings-section" aria-labelledby={ids.head} data-testid="connector" data-connector={name} data-online={online ? '' : undefined}>
      <h3 className="settings-heading" id={ids.head}>
        {name}
      </h3>
      <p className="field-hint" title={lastSeen ? fullTime(lastSeen) : undefined} data-testid="connector-status">
        {statusText(connector, now)}
      </p>
      {!hasToken && (
        <p className="dialog-notice" role="status" data-testid="connector-no-token">
          {t('Its key ended when your password changed. Create a new key and give it to the connector.')}
        </p>
      )}
      <h4 className="settings-subheading" id={ids.tiles}>
        {t('Tiles that run there')}
        {littleLeft(tiles.length, maxTiles) && <span className="settings-value">{t('{used} of {max}', { used: tiles.length, max: maxTiles })}</span>}
      </h4>
      {tiles.length === 0 ? (
        <p className="field-hint">{t('None yet. Ask the builder for a tile that runs at “{name}”, and allow it on your board.', { name })}</p>
      ) : (
        <ul className="secret-rows" aria-labelledby={ids.tiles}>
          {tiles.map((tile) => (
            <TileRow key={tile.widget} tile={tile} onOpen={() => setOpen(tile)} />
          ))}
        </ul>
      )}
      <TokenAndRemoval connector={connector} onToken={onToken} />
      {open && <TileRunDialog connectorId={id} connector={name} tile={open.widget} title={open.title} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** Where a tile that runs at the connector stands, in a few words. */
function stateWords({ state, reason }: Tile): string {
  switch (state) {
    case 'approved':
      return t('Allowed');
    case 'waits':
      return t('Waits for your yes');
    case 'changed':
      return t('Changed: waits for your yes');
    case 'no_files':
      return t('Its files have not come yet');
    case 'refused':
      return reason ? t('Cannot run there: {reason}', { reason: reasonText(reason) }) : t('Cannot run there');
    case 'no_connector':
      return t('No connector of this name');
  }
}

function TileRow({ tile, onOpen }: { tile: Tile; onOpen: () => void }) {
  const { widget, title, state } = tile;
  return (
    <li className="secret-row" data-widget={widget} data-state={state}>
      <div className="secret-head">
        <span className="secret-name">{title}</span>
        <span className="secret-meta">{stateWords(tile)}</span>
        {(state === 'approved' || state === 'waits' || state === 'changed') && (
          <span className="secret-actions">
            <button type="button" className="button button-small" onClick={onOpen}>
              {state === 'approved' ? t('See what runs') : t('Look and allow')}
            </button>
          </span>
        )}
      </div>
    </li>
  );
}

function TokenAndRemoval({ connector: { id }, onToken }: { connector: Connector; onToken: (made: ConnectorToken) => void }) {
  const [asking, setAsking] = useState<Asking | null>(() => {
    const back = confirmationFor<Remembered>('connectors')?.remember;
    return back?.connector === id ? (back.asking ?? null) : null;
  });
  const step = usePasswordStep('connectors', () => ({ connector: id, asking: asking ?? undefined }));
  const error = step.error && (
    <p className="form-error" role="alert">
      {step.error}
    </p>
  );
  if (asking === null) {
    return (
      <>
        <div className="secret-form">
          <button type="button" className="button" onClick={() => setAsking('token')}>
            <KeyIcon size={14} /> {t('Replace key')}
          </button>
          <button type="button" className="button button-danger" onClick={() => setAsking('remove')}>
            <TrashIcon size={14} /> {t('Remove the connector')}
          </button>
        </div>
        {error}
      </>
    );
  }
  const removing = asking === 'remove';
  const go = async (password: string) => {
    if (removing) await removeConnector(id, password);
    else onToken(await newConnectorToken(id, password));
    setAsking(null);
  };
  return (
    <>
      <form
        className="auth-form"
        onSubmit={(event) => {
          event.preventDefault();
          step.run(go);
        }}
      >
        <p className="field-hint">
          {removing
            ? t('Removing it ends its key, and your yes to each of its tiles goes with it: they run nowhere until you create a connector again and allow them.')
            : t('A new key ends the one it has now: the connector stops at once, until you give it the new one.')}
        </p>
        {step.field({ autoFocus: true })}
        <div className="secret-form">
          <button type="submit" className={removing ? 'button button-danger' : 'button button-primary'} disabled={step.busy || !step.ready}>
            {step.busy && <SpinnerIcon size={14} />}
            {removing ? t('Remove the connector') : t('Replace key')}
          </button>
          <button
            type="button"
            className="button"
            disabled={step.busy}
            onClick={() => {
              setAsking(null);
              step.clear();
            }}
          >
            {t('Cancel')}
          </button>
        </div>
      </form>
      {error}
    </>
  );
}
