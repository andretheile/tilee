// Server mode: the secrets in the settings. The page lists which
// secrets are set, when, and which widgets use them; the names widgets want that are not set yet,
// each with a field; and adds, replaces and deletes. A value is typed here, encrypted here for the
// runner that is connected now, and never shown again: no field is ever filled with a stored value.
// Every state says what is the case and what to do.
//
// The secrets of the tiles whose script runs at the person's connector are the connector's: each
// connector has its own part ("At home: home"), and a value there is encrypted for the connector's
// key and sent to its route, never to the workspace.

import { useEffect, useId, useState } from 'react';
import { MAX_SECRETS, type ConnectorInfo, type SecretsResponse } from '../shared/index.ts';
import { canReach, connectorSecretErrorText, secretErrorText, type BoardClient, type ClientState } from '../client.ts';
import { secretNameText } from '../i18n/errors.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { CheckIcon, KeyIcon, LockIcon, PlusIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { useWaking, waitingWord } from './Waking.tsx';
import { useUnsaved } from './settings-foot.tsx';
import { settingsPlace } from '../settings-place.ts';
import { shownTitle } from '../tile-names.ts';

/** The one sentence every value field carries; `connector`: a field of the connector of that name. */
export function valueNote(connector?: string): string {
  if (connector !== undefined) return t('The value goes encrypted from this page to your connector “{name}”. The hub passes it on and cannot read it, and nobody can see it here again.', { name: connector });
  return t('The value goes encrypted from this page to your workspace. The hub passes it on and cannot read it, and nobody can see it here again.');
}

/** What is the case with the connector `name` (null: the account has none of that name), and what to do; null when its secrets can be set now. */
export function connectorSecretsNotice(connector: ConnectorInfo | null, name: string): string | null {
  if (!connector) return t('This tile runs at your connector “{name}”, which you do not have yet. Make it in {place}; its secrets can be entered once it is connected.', { name, place: settingsPlace('connectors') });
  if (!connector.online) return t('Your connector “{name}” is not connected. Its secrets can be entered once it is.', { name });
  if (!connector.publicKey) return t('Your connector “{name}” is starting. Its secrets can be entered in a moment.', { name });
  return null;
}

/** `text` is read in the page's language when it is shown, the workspace's reason too. */
type Outcome = { tone: 'ok' | 'error'; text: () => string } | null;

/** "Weather and Strava", from widget names. */
function widgetList(names: readonly string[], titleOf: (name: string) => string): string {
  const titles = names.map(titleOf);
  if (titles.length <= 1) return titles[0] ?? '';
  return t('{first} and {last}', { first: titles.slice(0, -1).join(', '), last: titles.at(-1) ?? '' });
}

/**
 * What is the case with the workspace, and what to do; null when secrets can be set now. `wakes`: it
 * sleeps or wakes, and what is set or deleted now waits for it. `noWorkspace`: the board is on the hub.
 */
export function secretsNotice(secrets: SecretsResponse, wakes: boolean, noWorkspace: boolean): string | null {
  const online = secrets.workspace.online;
  if (noWorkspace && !online) return t("You don't have a workspace yet. Secrets are kept there, for your tiles' scripts.");
  if (!secrets.available) {
    // A workspace on its person's own computer has no administrator.
    const own = secrets.workspace.ownMachine === true;
    if (secrets.reason === 'not_protected') {
      return own
        ? t('Your workspace runs on your own computer and has not said that it keeps secrets out of your agents’ reach, which it does only in the container of compose.workspace.yaml. Until then nothing can be set here.')
        : t('Your workspace needs an update before it can keep secrets: it does not yet keep them out of your agent’s reach. Ask your administrator to update it. Until then nothing can be set here.');
    }
    if (own) return online ? t('Your workspace on your own computer has not said yet whether it can keep secrets. It says so when it connects.') : t('Your workspace is offline. Start it, and its secrets show here.');
    return online
      ? t('Your workspace has not said whether it can keep secrets, which means it needs an update. Ask your administrator to update it.')
      : t('Your workspace is offline. Start it, and its secrets show here.');
  }
  if (!online && wakes) return t('Your workspace is waking. The list shows what it last reported; what you set or delete now waits for it a moment.');
  if (!online) return t('Your workspace is offline. The list shows what it last reported; to set or delete a secret, start it.');
  if (!secrets.publicKey) return t('Your workspace is starting. Secrets can be set in a moment.');
  return null;
}

/** "Not set yet. Weather needs it: enter it here." */
function wantedText(widgets: string, count: number, ready: boolean): string {
  if (count === 1) return ready ? t('Not set yet. {widgets} needs it: enter it here.', { widgets }) : t('Not set yet. {widgets} needs it.', { widgets });
  return ready ? t('Not set yet. {widgets} need it: enter it here.', { widgets }) : t('Not set yet. {widgets} need it.', { widgets });
}

export function SecretsSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const secrets = state.secrets;
  const now = useNow(60_000);
  const noteId = useId();
  useEffect(() => {
    void client.openSecrets();
    return () => client.dropSecrets();
  }, [client]);
  // The connectors' secrets, each under its own heading; not while acting for a page account, which has none.
  const own = state.actor === null;
  useEffect(() => {
    if (!own) return;
    void client.openConnectors();
    return () => client.dropConnectors();
  }, [client, own]);
  if (!secrets) return <p className="share-hint settings-body">{t('Loading…')}</p>;

  const titleOf = (name: string) => shownTitle(state.board?.widgets[name]?.manifest) ?? name;
  // A sleeping workspace is woken for a secret, which waits for it meanwhile.
  const wakes = secrets.available && !secrets.workspace.online && canReach(state.board?.workspace ?? secrets.workspace);
  const notice = secretsNotice(secrets, wakes, state.workspaceMode === 'hub');
  const ready = notice === null || wakes;
  const set = secrets.secrets;
  const wanted = secrets.wanted;

  return (
    <div className="settings-body secrets-settings" data-state={!secrets.available ? (secrets.reason ?? 'unavailable') : !secrets.workspace.online ? 'offline' : ready ? 'ready' : 'starting'}>
      {notice && (
        <p className="dialog-notice" role="status" data-testid="secrets-notice">
          {notice}
        </p>
      )}
      {ready && (
        <p className="secret-note" id={noteId}>
          <LockIcon size={12} /> {valueNote()}
        </p>
      )}

      {wanted.length > 0 && (
        <section className="settings-section" aria-labelledby={`${noteId}-wanted`}>
          <h3 className="settings-heading" id={`${noteId}-wanted`}>
            {t('Wanted by your tiles')}
            <span className="settings-value">{t('{n} not set', { n: wanted.length })}</span>
          </h3>
          <ul className="secret-rows">
            {wanted.map((w) => (
              <li key={w.name} className="secret-row" data-name={w.name} data-state="wanted">
                <div className="secret-head">
                  <code className="secret-name">{w.name}</code>
                  <span className="secret-meta">{wantedText(widgetList(w.widgets, titleOf), w.widgets.length, ready)}</span>
                </div>
                {ready && <ValueForm name={w.name} client={client} noteId={noteId} action="Set" />}
              </li>
            ))}
          </ul>
        </section>
      )}

      {secrets.available && (
        <section className="settings-section" aria-labelledby={`${noteId}-set`}>
          <h3 className="settings-heading" id={`${noteId}-set`}>
            {t('Set in your workspace')}
            <span className="settings-value">{t('{used} of {max}', { used: set.length, max: MAX_SECRETS })}</span>
          </h3>
          {set.length === 0 ? (
            <p className="field-hint">
              {wanted.length > 0 ? t('None yet.') : t('None yet. When a tile needs a key or a token, its name shows here; you can also add one below.')}
            </p>
          ) : (
            <ul className="secret-rows">
              {set.map((secret) => (
                <SetSecretRow
                  key={secret.name}
                  name={secret.name}
                  updatedAt={secret.updatedAt}
                  usedBy={secret.usedBy.length > 0 ? widgetList(secret.usedBy, titleOf) : null}
                  now={now}
                  ready={ready}
                  client={client}
                  noteId={noteId}
                />
              ))}
            </ul>
          )}
        </section>
      )}

      {ready && set.length < MAX_SECRETS && <AddSecret client={client} taken={new Set([...set.map((s) => s.name), ...wanted.map((w) => w.name)])} noteId={noteId} />}

      {own && state.connectors?.connectors.map((connector) => <ConnectorSecrets key={connector.id} connector={connector} client={client} titleOf={titleOf} now={now} />)}
    </div>
  );
}

/** The secrets of one connector, apart from the workspace's: what its tiles want, what it holds, and a new one. */
function ConnectorSecrets({ connector, client, titleOf, now }: { connector: ConnectorInfo; client: BoardClient; titleOf: (name: string) => string; now: number }) {
  const ids = useId();
  const notice = connectorSecretsNotice(connector, connector.name);
  const ready = notice === null;
  const set = connector.secrets;
  const wanted = connector.wanted;
  return (
    <section className="settings-section connector-secrets" aria-labelledby={`${ids}-head`} data-testid="connector-secrets" data-connector={connector.name} data-state={ready ? 'ready' : 'offline'}>
      <h3 className="settings-heading" id={`${ids}-head`}>
        {t('At home: {name}', { name: connector.name })}
        <span className="settings-value">{t('{used} of {max}', { used: set.length, max: MAX_SECRETS })}</span>
      </h3>
      {notice && (
        <p className="dialog-notice" role="status">
          {notice}
        </p>
      )}
      {ready && (
        <p className="secret-note" id={`${ids}-note`}>
          <LockIcon size={12} /> {valueNote(connector.name)}
        </p>
      )}
      {wanted.length === 0 && set.length === 0 ? (
        <p className="field-hint">{t('None yet. When a tile that runs there needs a key or a token, its name shows here.')}</p>
      ) : (
        <ul className="secret-rows">
          {wanted.map((w) => (
            <li key={w.name} className="secret-row" data-name={w.name} data-state="wanted">
              <div className="secret-head">
                <code className="secret-name">{w.name}</code>
                <span className="secret-meta">{wantedText(widgetList(w.widgets, titleOf), w.widgets.length, ready)}</span>
              </div>
              {ready && <ValueForm name={w.name} client={client} noteId={`${ids}-note`} action="Set" connector={connector} />}
            </li>
          ))}
          {set.map((secret) => (
            <SetSecretRow
              key={secret.name}
              name={secret.name}
              updatedAt={secret.updatedAt}
              usedBy={secret.usedBy.length > 0 ? widgetList(secret.usedBy, titleOf) : null}
              now={now}
              ready={ready}
              client={client}
              noteId={`${ids}-note`}
              connector={connector}
            />
          ))}
        </ul>
      )}
      {ready && set.length < MAX_SECRETS && (
        <AddSecret client={client} taken={new Set([...set.map((s) => s.name), ...wanted.map((w) => w.name)])} noteId={`${ids}-note`} connector={connector} />
      )}
    </section>
  );
}

/** A field for one value, with its button and what came of it. The field never holds a stored value. A tile's set-up card uses it too. */
export function ValueForm({
  name,
  client,
  noteId,
  action,
  onDone,
  autoFocus = false,
  connector,
}: {
  name: string;
  client: BoardClient;
  noteId: string;
  action: 'Set' | 'Replace';
  onDone?: () => void;
  autoFocus?: boolean;
  /** The value is the connector's: encrypted for its key, sent to its route. */
  connector?: ConnectorInfo;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const waking = useWaking(client);
  useUnsaved(!busy && value !== '');
  const submit = async () => {
    if (!value.trim() || busy) return;
    setBusy(true);
    setOutcome(null);
    try {
      if (connector) await client.setConnectorSecret(connector.id, name, value);
      else await client.setSecret(name, value);
      setValue('');
      setOutcome({ tone: 'ok', text: () => (connector ? t('Stored at your connector “{name}”.', { name: connector.name }) : t('Stored in your workspace.')) });
      onDone?.();
    } catch (error) {
      setOutcome({ tone: 'error', text: () => (connector ? connectorSecretErrorText(error, connector.name) : secretErrorText(error)) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <form
        className="secret-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          className="input"
          type="password"
          aria-label={t('Value of {name}', { name })}
          aria-describedby={noteId}
          placeholder={t('Paste the value')}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus={autoFocus}
          value={value}
          disabled={busy}
          onChange={(event) => {
            setValue(event.target.value);
            if (outcome?.tone === 'error') setOutcome(null);
          }}
        />
        <button type="submit" className="button button-primary" disabled={busy || !value.trim()} data-waiting={busy && waking ? '' : undefined}>
          {busy ? <SpinnerIcon size={12} /> : <KeyIcon size={12} />}
          {busy && waking ? waitingWord() : busy ? t('Sending') : action === 'Set' ? t('Set') : t('Replace')}
        </button>
      </form>
      {outcome && (
        <p className={outcome.tone === 'ok' ? 'secret-status' : 'form-error'} role={outcome.tone === 'ok' ? 'status' : 'alert'}>
          {outcome.tone === 'ok' && <CheckIcon size={12} />} {outcome.text()}
        </p>
      )}
    </>
  );
}

interface SetSecretRowProps {
  name: string;
  updatedAt: string;
  /** The titles of the widgets that use it, or null when none does. */
  usedBy: string | null;
  now: number;
  ready: boolean;
  client: BoardClient;
  noteId: string;
  /** A secret of this connector, not the workspace's. */
  connector?: ConnectorInfo;
}

function SetSecretRow({ name, updatedAt, usedBy, now, ready, client, noteId, connector }: SetSecretRowProps) {
  const [mode, setMode] = useState<'idle' | 'replace' | 'delete'>('idle');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const waking = useWaking(client);
  const remove = async () => {
    setBusy(true);
    setOutcome(null);
    try {
      if (connector) await client.deleteConnectorSecret(connector.id, name);
      else await client.deleteSecret(name);
    } catch (error) {
      setOutcome({ tone: 'error', text: () => (connector ? connectorSecretErrorText(error, connector.name, true) : secretErrorText(error, true)) });
      setMode('idle');
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="secret-row" data-name={name} data-state="set">
      <div className="secret-head">
        <code className="secret-name">{name}</code>
        <span className="secret-meta" title={fullTime(updatedAt)}>
          {usedBy === null
            ? t('Set {when}, used by no tile', { when: relativeTime(updatedAt, now) })
            : t('Set {when}, used by {widgets}', { when: relativeTime(updatedAt, now), widgets: usedBy })}
        </span>
        {ready && mode === 'idle' && (
          <span className="secret-actions">
            <button type="button" className="button button-small" onClick={() => setMode('replace')}>
              {t('Replace')}
            </button>
            <button type="button" className="button button-small button-danger" aria-label={t('Delete {name}', { name })} onClick={() => setMode('delete')}>
              <TrashIcon size={12} />
            </button>
          </span>
        )}
      </div>
      {ready && mode === 'replace' && (
        <div className="secret-replace">
          <ValueForm name={name} client={client} noteId={noteId} action="Replace" autoFocus onDone={() => setMode('idle')} connector={connector} />
          <button type="button" className="button button-small" onClick={() => setMode('idle')}>
            {t('Keep the stored one')}
          </button>
        </div>
      )}
      {ready && mode === 'delete' && (
        <div className="secret-confirm" role="group" aria-label={t('Delete {name}?', { name })}>
          <p>{t('Delete {name}? Scripts that use it no longer get it.', { name })}</p>
          <button type="button" className="button button-small button-danger" disabled={busy} data-waiting={busy && waking ? '' : undefined} onClick={() => void remove()}>
            {busy ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />} {busy && waking ? waitingWord() : t('Delete')}
          </button>
          <button type="button" className="button button-small" disabled={busy} onClick={() => setMode('idle')}>
            {t('Keep it')}
          </button>
        </div>
      )}
      {outcome && (
        <p className="form-error" role="alert">
          {outcome.text()}
        </p>
      )}
    </li>
  );
}

/** A secret no widget asks for yet: a name and a value. */
function AddSecret({ client, taken, noteId, connector }: { client: BoardClient; taken: ReadonlySet<string>; noteId: string; connector?: ConnectorInfo }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const ids = { name: useId(), value: useId() };
  const waking = useWaking(client);
  useUnsaved(!busy && open && (name !== '' || value !== ''));
  if (!open) {
    return (
      <div>
        <button type="button" className="button" onClick={() => setOpen(true)}>
          <PlusIcon size={13} /> {connector ? t('Add a secret at your connector') : t('Add a secret')}
        </button>
        {outcome && (
          <p className="secret-status" role="status">
            <CheckIcon size={12} /> {outcome.text()}
          </p>
        )}
      </div>
    );
  }
  const submit = async () => {
    const problem = secretNameText(name);
    if (problem) {
      setOutcome({ tone: 'error', text: () => problem });
      return;
    }
    if (taken.has(name)) {
      setOutcome({ tone: 'error', text: () => t('{name} is in the list above: set or replace it there.', { name }) });
      return;
    }
    setBusy(true);
    setOutcome(null);
    try {
      if (connector) await client.setConnectorSecret(connector.id, name, value);
      else await client.setSecret(name, value);
      setName('');
      setValue('');
      setOpen(false);
      setOutcome({ tone: 'ok', text: () => (connector ? t('{name} is stored at your connector “{connector}”.', { name, connector: connector.name }) : t('{name} is stored in your workspace.', { name })) });
    } catch (error) {
      setOutcome({ tone: 'error', text: () => (connector ? connectorSecretErrorText(error, connector.name) : secretErrorText(error)) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-section">
      <h3 className="settings-heading">{connector ? t('Add a secret at your connector') : t('Add a secret')}</h3>
      <form
        className="secret-add"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field" htmlFor={ids.name}>
          <span className="field-label">{t('Name')}</span>
          <input
            id={ids.name}
            className="input secret-name-input"
            // i18n-ignore: an example of a name, which is the same in every language.
            placeholder="WEATHER_API_KEY"
            autoComplete="off"
            spellCheck={false}
            maxLength={64}
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.target.value.toUpperCase().replace(/[\s-]/g, '_'))}
          />
        </label>
        <label className="field" htmlFor={ids.value}>
          <span className="field-label">{t('Value')}</span>
          <input
            id={ids.value}
            className="input"
            type="password"
            aria-describedby={noteId}
            placeholder={t('Paste the value')}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={value}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <div className="secret-add-actions">
          <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>
            {t('Cancel')}
          </button>
          <button type="submit" className="button button-primary" disabled={busy || !name || !value.trim()} data-waiting={busy && waking ? '' : undefined}>
            {busy ? <SpinnerIcon size={12} /> : <KeyIcon size={12} />}
            {busy && waking ? waitingWord() : busy ? t('Sending') : t('Add')}
          </button>
        </div>
      </form>
      {outcome?.tone === 'error' && (
        <p className="form-error" role="alert">
          {outcome.text()}
        </p>
      )}
      <p className="field-hint">{t('A tile’s script gets a secret only when its widget.json names it. Ask your agent to name it there.')}</p>
    </section>
  );
}
