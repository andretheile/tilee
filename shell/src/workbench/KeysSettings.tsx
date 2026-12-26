// The keys in the settings: which are stored, when, and which tiles use them; the ones that tiles want and that are not
// stored yet, each with a field; and adding, replacing and deleting one. Every state says what is the case and what to do.
//
// The keys of the tiles whose script runs at one of the person's connectors are that connector's: each has a part of its
// own ("At home: home").

import { useId } from 'react';
import { littleLeft, WithHint } from '../components/Hint.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { session } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { canReach } from '../rules/workspace.ts';
import { useLoaded, type Connector, type Secrets } from '../server/index.ts';
import { MAX_SECRETS } from '../shared/index.ts';
import { useWorkspace } from '../workspace/index.ts';
import { connectors, connectorSecretsNotice } from './connectors.ts';
import { useKeyPlace } from './key-place.ts';
import { AddKey, StoredKey, WantedKey } from './KeyRows.tsx';
import { secrets, secretsNotice } from './secrets.ts';

const names = ({ secrets: stored, wanted }: Pick<Secrets, 'secrets' | 'wanted'>) => new Set([...stored, ...wanted].map(({ name }) => name));

/** A heading that says how many keys are stored once there is little room left. */
function KeysHeading({ id, words, stored }: { id: string; words: string; stored: number }) {
  return (
    <h3 className="settings-heading" id={id}>
      {words}
      {littleLeft(stored, MAX_SECRETS) && <span className="settings-value">{t('{used} of {max}', { used: stored, max: MAX_SECRETS })}</span>}
    </h3>
  );
}

export function KeysSettings() {
  const { value: keys } = useLoaded(secrets);
  const { onHub, acting } = session.use();
  const workspace = useWorkspace();
  // A page account has no connector.
  const own = useLoaded(connectors, !acting).value?.connectors ?? [];
  const place = useKeyPlace(null);
  const ids = useId();
  if (!keys) return <LoadingRows />;
  const { available, workspace: where, reason, secrets: stored, wanted } = keys;
  // A sleeping workspace is woken for a key, which waits for it meanwhile.
  const wakes = available && !where.online && canReach(workspace ?? where);
  const notice = secretsNotice(keys, wakes, onHub);
  const ready = notice === null || wakes;
  return (
    <div className="settings-body secrets-settings" data-state={!available ? (reason ?? 'unavailable') : !where.online ? 'offline' : ready ? 'ready' : 'starting'}>
      {notice && (
        <p className="dialog-notice" role="status" data-testid="secrets-notice">
          {notice}
        </p>
      )}
      {wanted.length > 0 && (
        <section className="settings-section" aria-labelledby={`${ids}-wanted`}>
          <h3 className="settings-heading" id={`${ids}-wanted`}>
            {t('Wanted by your tiles')}
          </h3>
          <ul className="secret-rows">
            {wanted.map((key) => (
              <WantedKey key={key.name} {...key} place={place} ready={ready} />
            ))}
          </ul>
        </section>
      )}
      {available && stored.length > 0 && (
        <section className="settings-section" aria-labelledby={`${ids}-set`}>
          <KeysHeading id={`${ids}-set`} words={t('Your keys')} stored={stored.length} />
          <ul className="secret-rows">
            {stored.map((key) => (
              <StoredKey key={key.name} {...key} place={place} ready={ready} />
            ))}
          </ul>
        </section>
      )}
      {ready && stored.length < MAX_SECRETS && <AddKey place={place} taken={names(keys)} />}
      {own.map((connector) => (
        <ConnectorKeys key={connector.id} connector={connector} />
      ))}
    </div>
  );
}

/** The keys of one connector, apart from the workspace's. */
function ConnectorKeys({ connector }: { connector: Connector }) {
  const id = useId();
  const place = useKeyPlace(connector);
  const notice = connectorSecretsNotice(connector, connector.name);
  const ready = notice === null;
  const { secrets: stored, wanted } = connector;
  const words = t('At home: {name}', { name: connector.name });
  return (
    <section className="settings-section connector-secrets" aria-labelledby={id} data-testid="connector-secrets" data-connector={connector.name} data-state={ready ? 'ready' : 'offline'}>
      <WithHint about={words} hint={place.note()}>
        <KeysHeading id={id} words={words} stored={stored.length} />
      </WithHint>
      {notice && (
        <p className="dialog-notice" role="status">
          {notice}
        </p>
      )}
      {wanted.length + stored.length > 0 && (
        <ul className="secret-rows">
          {wanted.map((key) => (
            <WantedKey key={key.name} {...key} place={place} ready={ready} />
          ))}
          {stored.map((key) => (
            <StoredKey key={key.name} {...key} place={place} ready={ready} />
          ))}
        </ul>
      )}
      {ready && stored.length < MAX_SECRETS && <AddKey place={place} taken={names(connector)} />}
    </section>
  );
}
