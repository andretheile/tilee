// The person's connectors, small programs on a computer at their home (crates/workbench/src/connectors): the list with each
// one's tiles and keys, making and removing one, and the yes to what a tile runs there.

import { t } from '../i18n/index.ts';
import { encryptSecretValue } from '../login-crypto.ts';
import { HubError } from '../request.ts';
import { ask, askOnce, kept, type Connector, type ConnectorToken, type TileRun } from '../server/index.ts';
import { settingsPlace } from '../settings-place.ts';
import { done, valueToStore } from './runner.ts';
import { secretErrorText } from './secrets.ts';
import { stamp } from './stamp.ts';

export const connectors = kept('GET /api/connectors');

/** Another number whenever something of a connector may be another one: what a tile runs there is asked for again. */
export const useConnectorsStamp = stamp('connectors');

/** A new connector and its token, which is shown once. */
export async function createConnector(name: string, password: string): Promise<ConnectorToken> {
  const made = await askOnce('POST /api/connectors', { body: { name, password } });
  void connectors.again();
  return made;
}

/** A new token for the connector; the old one ends at once. */
export async function newConnectorToken(id: string, password: string): Promise<ConnectorToken> {
  const made = await askOnce('POST /api/connectors/{id}/token', { id, body: { password } });
  void connectors.again();
  return made;
}

/** Removes the connector, with the yes of each of its tiles. */
export async function removeConnector(id: string, password: string): Promise<void> {
  await askOnce('DELETE /api/connectors/{id}', { id, body: { password } });
  void connectors.again();
}

/** What the person says yes to for a tile that runs at the connector: its files, command, keys and places. */
export const tileRun = (id: string, tile: string): Promise<TileRun> => ask('GET /api/connectors/{id}/tiles/{tile}', { id, tile });

/** The yes to exactly the files of `digest`, with an address for each place; again with the same digest, new addresses. */
export async function allowTile(id: string, tile: string, digest: string, reaches: Record<string, string>): Promise<void> {
  await askOnce('POST /api/connectors/{id}/tiles/{tile}/approval', { id, tile, body: { digest, reaches } });
  void connectors.again();
}

/** The yes taken back: nothing of the tile runs at the connector any more. */
export async function takeBackTile(id: string, tile: string): Promise<void> {
  await askOnce('DELETE /api/connectors/{id}/tiles/{tile}/approval', { id, tile });
  void connectors.again();
}

const noAnswer = () => t('The connector did not answer. Look at the list: it shows what is stored.');

/** Stores a key at a connector, sealed for the key that it reported. */
export async function setConnectorSecret(id: string, name: string, value: string): Promise<void> {
  const stored = valueToStore(name, value);
  const now = await ask('GET /api/connectors');
  connectors.change(() => now);
  const connector = now.connectors.find((one) => one.id === id);
  if (!connector) throw new HubError('no such connector', 'unknown_connector', 404); // i18n-ignore
  if (!connector.online || !connector.publicKey) throw new HubError('offline', 'connector_offline', 409); // i18n-ignore
  const body = await encryptSecretValue(stored, name, connector.publicKey);
  await done(await askOnce('PUT /api/connectors/{id}/secrets/{name}', { id, name, body }), () => t('The connector did not store it.'), noAnswer);
  void connectors.again();
}

/** Resolves once it is gone. */
export async function deleteConnectorSecret(id: string, name: string): Promise<void> {
  await done(await askOnce('DELETE /api/connectors/{id}/secrets/{name}', { id, name }), () => t('The connector did not delete it.'), noAnswer);
  void connectors.again();
}

/** As secretErrorText, for a key of the connector `name`: its own words where they differ. */
export function connectorSecretErrorText(error: unknown, name: string, deleting = false): string {
  if (error instanceof HubError && error.code === 'connector_offline') {
    return deleting ? t('Your connector “{name}” is not connected. Start it, then delete the key again.', { name }) : t('Your connector “{name}” is not connected. Start it, then enter the value again.', { name });
  }
  if (error instanceof HubError && error.code === 'too_many_secrets') return t('A connector keeps at most 50 keys. Delete one first.');
  return secretErrorText(error, deleting);
}

/** The sentence every value field of the connector `name` carries. */
export const connectorValueNote = (name: string): string =>
  t('The value goes encrypted from this page to your connector “{name}”. The server passes it on and cannot read it, and nobody can see it here again.', { name });

/** What is the case with the connector `name` (null: the account has none of that name), and what to do; null when its keys can be set now. */
export function connectorSecretsNotice(connector: Connector | null, name: string): string | null {
  if (!connector) return t('This tile runs at your connector “{name}”, which you do not have yet. Create it in {place}; its keys can be entered once it is connected.', { name, place: settingsPlace('connectors') });
  if (!connector.online) return t('Your connector “{name}” is not connected. Its keys can be entered once it is.', { name });
  if (!connector.publicKey) return t('Your connector “{name}” is starting. Its keys can be entered in a moment.', { name });
  return null;
}
