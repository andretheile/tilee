// Server mode: "Connectors" in the settings. A connector is a small program on a computer of the
// person's at home that runs the scripts of the tiles they allow there (crates/workbench/src/connectors).
// Here the person makes one (a name and their password), sees its token once, sees whether it is
// connected and which tiles run there with where each stands (each leading to its yes), makes a new
// token, and removes it with their password.
//
// Only for a person's own account, never while acting for a page account (settings-entries.ts). An
// account whose board lives on the hub is told that it has no connector, and why.

import { useEffect, useId, useState } from 'react';
import type { ConnectorInfo, ConnectorTile, ConnectorTokenResponse, TileRunState } from '../shared/index.ts';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { CheckIcon, CopyIcon, KeyIcon, PlugIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { confirmationFor, usePasswordAgain } from './SignIns.tsx';
import { reasonText, TileRunDialog } from './TileRun.tsx';
import { useUnsaved } from './settings-foot.tsx';

/** The name a new connector is offered. */
const DEFAULT_NAME = 'home';

/** Where a tile that runs at the connector stands, in a few words. */
function stateWords(state: TileRunState): string {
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
      return t('Cannot run there');
    case 'no_connector':
      return t('No connector of this name');
  }
}

export function ConnectorSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const loaded = state.connectors;
  const [made, setMade] = useState<ConnectorTokenResponse | null>(null);
  useEffect(() => {
    void client.openConnectors();
    return () => client.dropConnectors();
  }, [client]);

  if (!loaded) return <p className="share-hint settings-body">{t('Loading…')}</p>;
  return (
    <div className="settings-body connector-settings" data-testid="connector-settings">
      <p className="field-hint">
        {t('A connector is a small program on a computer in your home, such as a Raspberry Pi, that runs the scripts of the tiles you allow there. Only it reaches your home network, a smart plug for example, and it runs nothing of a tile before you allow that tile on your board.')}
      </p>
      {loaded.unavailable === 'hub_board' ? (
        <p className="dialog-notice" role="status" data-testid="connector-unavailable">
          {t('Your board runs on the hub, which runs no scripts, so it has no connector: a connector runs the scripts your workspace builds, and you have no workspace yet.')}
        </p>
      ) : (
        <>
          {made && <MadeToken made={made} onDone={() => setMade(null)} />}
          {loaded.connectors.map((connector) => (
            <ConnectorView key={connector.id} connector={connector} client={client} maxTiles={loaded.maxTiles} onToken={setMade} />
          ))}
          {loaded.connectors.length < loaded.max && <MakeConnector client={client} onMade={setMade} />}
        </>
      )}
    </div>
  );
}

/** What the connectors keep of a form across a confirmation: the new connector's name, or a connector's open step. */
interface ConnectorsKept {
  make: string;
  connector: string;
  asking: 'token' | 'remove';
}

/** A name and the password (or a confirmation): a new connector, and its token. */
function MakeConnector({ client, onMade }: { client: BoardClient; onMade: (made: ConnectorTokenResponse) => void }) {
  const ids = { head: useId(), name: useId(), password: useId() };
  const [name, setName] = useState(() => confirmationFor<ConnectorsKept>('connectors')?.remember.make ?? DEFAULT_NAME);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = usePasswordAgain(client, 'connectors', () => ({ make: name }));
  useUnsaved(!busy && (name !== DEFAULT_NAME || password !== ''));
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onMade(await client.createConnector(name.trim(), password));
      asked.done();
      setPassword('');
    } catch (failure) {
      asked.refused(failure);
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-section" aria-labelledby={ids.head}>
      <h3 className="settings-heading" id={ids.head}>
        {t('Make a connector')}
      </h3>
      <form className="auth-form" onSubmit={(event) => void submit(event)}>
        <label className="field" htmlFor={ids.name}>
          <span className="field-label">{t('Its name')}</span>
          <input
            id={ids.name}
            className="input"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={40}
            required
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.target.value.toLowerCase())}
          />
          <span className="field-hint">{t('Lower-case letters, digits and -. A tile names it to run there.')}</span>
        </label>
        {asked.without ? (
          asked.field
        ) : (
          <label className="field" htmlFor={ids.password}>
            <span className="field-label">{t('Current password')}</span>
            <input id={ids.password} className="input" type="password" autoComplete="current-password" required value={password} disabled={busy} onChange={(event) => setPassword(event.target.value)} />
          </label>
        )}
        <div className="secret-form">
          <button type="submit" className="button button-primary" disabled={busy || !name.trim() || !asked.ready(password)}>
            {busy ? <SpinnerIcon size={14} /> : <PlugIcon size={14} />} {t('Make the connector')}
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

/**
 * What the connector needs to start: its token, and the command with this server's address. The steps
 * themselves are docker/README.md's, "A connector at home"; here only what to copy, and where they are.
 */
function MadeToken({ made, onDone }: { made: ConnectorTokenResponse; onDone: () => void }) {
  const id = useId();
  const command = `BOARD_HUB_URL=${made.hubUrl} docker compose -f compose.connector.yaml up -d --build`;
  return (
    <section className="settings-section source-token" aria-labelledby={id} data-testid="connector-token">
      <h3 className="settings-heading" id={id}>
        {t('The token of “{name}”', { name: made.name })}
      </h3>
      <p className="dialog-notice" role="status">
        {t('This token is shown only once. Copy it now and give it to your connector. Keep it secret: whoever has it runs the tiles you allow at home, with their secrets.')}
      </p>
      <CopyField value={made.token} label={t('The connector’s token')} />
      <p className="field-hint">
        {t('On the computer at home, in a copy of this repository, save the token in the file connector-token beside compose.connector.yaml, readable only by you. Then start the connector with this command:')}
      </p>
      <CopyField value={command} label={t('Start command')} />
      <p className="field-hint">{t('It needs Docker there. docker/README.md, section “A connector at home”, says each step.')}</p>
      <div className="secret-form">
        <button type="button" className="button button-primary" onClick={onDone}>
          {t('I have kept it')}
        </button>
      </div>
    </section>
  );
}

function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="secret-form">
      <input className="input" readOnly value={value} aria-label={label} onFocus={(event) => event.currentTarget.select()} spellCheck={false} autoComplete="off" />
      <button
        type="button"
        className="button"
        aria-label={t('Copy {what}', { what: label })}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />} {copied ? t('Copied') : t('Copy')}
      </button>
    </div>
  );
}

interface ConnectorViewProps {
  connector: ConnectorInfo;
  client: BoardClient;
  maxTiles: number;
  onToken: (made: ConnectorTokenResponse) => void;
}

/** One connector: connected or not, its tiles, a new token, and removing it. */
function ConnectorView({ connector, client, maxTiles, onToken }: ConnectorViewProps) {
  const now = useNow(30_000);
  const ids = { head: useId(), tiles: useId() };
  const [asking, setAsking] = useState<'token' | 'remove' | null>(() => {
    const kept = confirmationFor<ConnectorsKept>('connectors')?.remember;
    return kept?.connector === connector.id ? (kept.asking ?? null) : null;
  });
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<ConnectorTile | null>(null);
  const asked = usePasswordAgain(client, 'connectors', () => ({ connector: connector.id, asking: asking ?? undefined }));

  const status = connector.online
    ? connector.since
      ? t('Connected since {when}', { when: relativeTime(connector.since, now) })
      : t('Connected')
    : connector.lastSeen
      ? t('Not connected · last seen {when}', { when: relativeTime(connector.lastSeen, now) })
      : t('Not connected yet');

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (asking === 'remove') await client.removeConnector(connector.id, password);
      else onToken(await client.newConnectorToken(connector.id, password));
      asked.done();
      setAsking(null);
      setPassword('');
    } catch (failure) {
      asked.refused(failure);
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby={ids.head} data-testid="connector" data-connector={connector.name} data-online={connector.online ? '' : undefined}>
      <h3 className="settings-heading" id={ids.head}>
        {connector.name}
        <span className="settings-value">{connector.online ? t('Connected') : t('Not connected')}</span>
      </h3>
      <p className="field-hint" title={connector.lastSeen ? fullTime(connector.lastSeen) : undefined} data-testid="connector-status">
        {status}
      </p>
      {!connector.hasToken && (
        <p className="dialog-notice" role="status" data-testid="connector-no-token">
          {t('Its token ended when your password changed. Make a new token and give it to the connector.')}
        </p>
      )}

      <h4 className="settings-subheading" id={ids.tiles}>
        {t('Tiles that run there')}
        <span className="settings-value">{t('{used} of {max}', { used: connector.tiles.length, max: maxTiles })}</span>
      </h4>
      {connector.tiles.length === 0 ? (
        <p className="field-hint">{t('None yet. Ask your agent for a tile that runs at “{name}”, and allow it on your board.', { name: connector.name })}</p>
      ) : (
        <ul className="secret-rows" aria-labelledby={ids.tiles}>
          {connector.tiles.map((tile) => (
            <li key={tile.widget} className="secret-row" data-widget={tile.widget} data-state={tile.state}>
              <div className="secret-head">
                <span className="secret-name">{tile.title}</span>
                <span className="secret-meta">{tile.state === 'refused' && tile.reason ? t('Cannot run there: {reason}', { reason: reasonText(tile.reason) }) : stateWords(tile.state)}</span>
                {tile.state !== 'refused' && tile.state !== 'no_files' && tile.state !== 'no_connector' && (
                  <span className="secret-actions">
                    <button type="button" className="button button-small" onClick={() => setOpen(tile)}>
                      {tile.state === 'approved' ? t('See what runs') : t('Look and allow')}
                    </button>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {asking === null ? (
        <div className="secret-form">
          <button type="button" className="button" onClick={() => setAsking('token')}>
            <KeyIcon size={14} /> {t('New token')}
          </button>
          <button type="button" className="button button-danger" onClick={() => setAsking('remove')}>
            <TrashIcon size={14} /> {t('Remove the connector')}
          </button>
        </div>
      ) : (
        <form className="auth-form" onSubmit={(event) => void confirm(event)}>
          <p className="field-hint">
            {asking === 'remove'
              ? t('Removing it ends its token, and your yes to each of its tiles goes with it: they run nowhere until you make a connector again and allow them.')
              : t('A new token ends the one it has now: the connector stops at once, until you give it the new one.')}
          </p>
          {asked.without ? (
            asked.field
          ) : (
            <label className="field">
              <span className="field-label">{t('Current password')}</span>
              <input className="input" type="password" autoComplete="current-password" required autoFocus value={password} disabled={busy} onChange={(event) => setPassword(event.target.value)} />
            </label>
          )}
          <div className="secret-form">
            <button type="submit" className={asking === 'remove' ? 'button button-danger' : 'button button-primary'} disabled={busy || !asked.ready(password)}>
              {busy && <SpinnerIcon size={14} />}
              {asking === 'remove' ? t('Remove the connector') : t('New token')}
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                setAsking(null);
                setPassword('');
                setError(null);
              }}
            >
              {t('Cancel')}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {open && <TileRunDialog client={client} connectorId={connector.id} connector={connector.name} widget={open.widget} title={open.title} onClose={() => setOpen(null)} />}
    </section>
  );
}
