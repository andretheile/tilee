// Connectors in the settings. A connector is a small program on a computer of the person's at home that runs the scripts of
// the tiles they allow there (crates/workbench/src/connectors). Here the person makes one (a name and their password), sees
// its token once, sees whether it is connected and which tiles run there with where each stands, makes a new token, and
// removes it.
//
// Only for a person's own account, never while acting for a page account (components/settings-entries.ts). An account whose
// board lives on the hub is told that it has no connector, and why.

import { useId, useState } from 'react';
import { PlugIcon, SpinnerIcon } from '../components/icons.tsx';
import { useUnsaved } from '../components/settings-foot.tsx';
import { confirmationFor } from '../components/SignIns.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import { useLoaded, type ConnectorToken } from '../server/index.ts';
import { ConnectorView, type Remembered } from './ConnectorView.tsx';
import { connectors, createConnector } from './connectors.ts';
import { CopyField } from './CopyField.tsx';
import { usePasswordStep } from './password-step.tsx';

export function ConnectorsSettings() {
  const { value } = useLoaded(connectors);
  const [made, setMade] = useState<ConnectorToken | null>(null);
  if (!value) return <LoadingRows />;
  return (
    <div className="settings-body connector-settings" data-testid="connector-settings">
      {value.unavailable === 'hub_board' ? (
        <p className="dialog-notice" role="status" data-testid="connector-unavailable">
          {t('Your board has no AI of its own yet. A connector runs the scripts your AI builds, so it has nothing to run yet.')}
        </p>
      ) : (
        <>
          {made && <MadeToken made={made} onDone={() => setMade(null)} />}
          {value.connectors.map((connector) => (
            <ConnectorView key={connector.id} connector={connector} maxTiles={value.maxTiles} onToken={setMade} />
          ))}
          {value.connectors.length < value.max && <MakeConnector onMade={setMade} />}
        </>
      )}
    </div>
  );
}

/** The name a new connector is offered. */
const DEFAULT_NAME = 'home';

/** A name and the password (or a confirmation): a new connector, and its token. */
function MakeConnector({ onMade }: { onMade: (made: ConnectorToken) => void }) {
  const ids = { head: useId(), name: useId(), password: useId() };
  const [name, setName] = useState(() => confirmationFor<Remembered>('connectors')?.remember.make ?? DEFAULT_NAME);
  const step = usePasswordStep('connectors', () => ({ make: name }));
  useUnsaved(!step.busy && (name !== DEFAULT_NAME || step.typed));
  return (
    <section className="settings-section" aria-labelledby={ids.head}>
      <h3 className="settings-heading" id={ids.head}>
        {t('New connector')}
      </h3>
      <form
        className="auth-form"
        onSubmit={(event) => {
          event.preventDefault();
          step.run(async (password) => onMade(await createConnector(name.trim(), password)));
        }}
      >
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
            disabled={step.busy}
            onChange={(event) => setName(event.target.value.toLowerCase())}
          />
          <span className="field-hint">{t('Lower-case letters, digits and -. A tile names it to run there.')}</span>
        </label>
        {step.field({ id: ids.password })}
        <div className="secret-form">
          <button type="submit" className="button button-primary" disabled={step.busy || !name.trim() || !step.ready}>
            {step.busy ? <SpinnerIcon size={14} /> : <PlugIcon size={14} />} {t('Create connector')}
          </button>
        </div>
      </form>
      {step.error && (
        <p className="form-error" role="alert">
          {step.error}
        </p>
      )}
    </section>
  );
}

/**
 * What the connector needs to start: its token, and the command with this server's address. The steps themselves are
 * docker/README.md's, "A connector at home"; here only what to copy, and where they are.
 */
function MadeToken({ made, onDone }: { made: ConnectorToken; onDone: () => void }) {
  const id = useId();
  return (
    <section className="settings-section source-token" aria-labelledby={id} data-testid="connector-token">
      <h3 className="settings-heading" id={id}>
        {t('The key of “{name}”', { name: made.name })}
      </h3>
      <p className="dialog-notice" role="status">
        {t('This key is shown only once. Copy it now and give it to your connector. Keep it secret: whoever has it runs the tiles you allow at home, with their keys and passwords.')}
      </p>
      <CopyField value={made.token} label={t('The connector’s key')} />
      <p className="field-hint">
        {t('On the computer at home, in a copy of this repository, save the key in the file connector-token beside compose.connector.yaml, readable only by you. Then start the connector with this command:')}
      </p>
      <CopyField value={`BOARD_HUB_URL=${made.hubUrl} docker compose -f compose.connector.yaml up -d --build`} label={t('Start command')} />
      <p className="field-hint">{t('It needs Docker there. docker/README.md, section “A connector at home”, says each step.')}</p>
      <div className="secret-form">
        <button type="button" className="button button-primary" onClick={onDone}>
          {t('I have kept it')}
        </button>
      </div>
    </section>
  );
}
