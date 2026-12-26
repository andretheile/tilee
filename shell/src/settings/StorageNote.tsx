// How much of its limits the account's data takes, under the settings' Data.

import { t } from '../i18n/index.ts';
import { kept, useLoaded, type StorageUse } from '../server/index.ts';
import { megabytes, sizeText } from '../words/storage.ts';

/** From this share of its limit, a storage line shows in the settings' list. */
const NEAR_LIMIT = 0.8;

/**
 * The lines of how much the tiles' data and the workspace take, under the settings' Data: each only
 * near its limit or over it; the Database entry shows the workspace's in full.
 */
export function StorageNote() {
  const { value } = useLoaded(kept('GET /api/me/storage'));
  return value && <Lines storage={value} />;
}

function Lines({ storage }: { storage: StorageUse }) {
  const data = storage.used >= storage.limit * NEAR_LIMIT;
  const space = storage.workspace;
  const workspace = space !== null && (space.over || space.files + space.database >= space.limit * NEAR_LIMIT);
  if (!data && !workspace) return null;
  return (
    <div className="settings-storage">
      {data && (
        <p className="menu-storage" data-testid="storage" title={t('The data your tiles keep on this server, of what it keeps for you')}>
          {t('Tile data: {used} of {limit}', { used: megabytes(storage.used), limit: megabytes(storage.limit) })}
        </p>
      )}
      {workspace && storage.workspace && (
        <p className="menu-storage" data-testid="workspace-usage" data-over={storage.workspace.over ? '' : undefined} title={t("Your files and database together, of the space you have")}>
          {storage.workspace.databasePresent === false
            ? t('Files: {used} of {limit} (no database yet)', { used: sizeText(storage.workspace.files), limit: sizeText(storage.workspace.limit) })
            : t('Files and database: {used} of {limit}', { used: sizeText(storage.workspace.files + storage.workspace.database), limit: sizeText(storage.workspace.limit) })}
        </p>
      )}
    </div>
  );
}
