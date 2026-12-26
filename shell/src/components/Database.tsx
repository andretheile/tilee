// The settings' view of the workspace's database: its tables with
// their columns and sizes, and the allowance that the file space and the database share. It only
// shows: there is no way to type SQL here. The tables are asked of the runner when the view opens;
// the allowance is the runner's last report. Below them, what the workspace gave the person:
// each file with its size and where it is, and a way to delete it.

import { useCallback, useEffect, useState } from 'react';
import type { DbResponse, GivenFileInfo, WorkspaceUsage } from '../shared/index.ts';
import { HubError, isWaking, notWokenSentence, wakeFailure, type BoardClient, type ClientState } from '../client.ts';
import { t } from '../i18n/index.ts';
import { kept, useKept } from '../server/index.ts';
import { sizeText } from '../words/storage.ts';
import { littleLeft, WithHint } from './Hint.tsx';
import { FileIcon, ImageIcon, ReloadIcon, SpinnerIcon, TrashIcon, WarningIcon } from './icons.tsx';
import { LoadingRows } from './Skeleton.tsx';
import { AssistantTables, KeptOriginals } from './TablesAndKept.tsx';
import { WaitingForWorkspace } from './Waking.tsx';

const REASONS: Record<NonNullable<DbResponse['reason']>, () => string> = {
  no_workspace: () => t('No database yet: it comes with your own AI.'),
  not_protected: () => t('There is no database for tiles yet: this server needs an update first. Ask your administrator.'),
  no_database: () => t('There is no database for tiles yet: this server needs an update first. Ask your administrator.'),
  workspace_offline: () => t('Your AI is offline. You see what is in the database once it is back.'),
  unavailable: () => t('The database did not answer just now. Try again in a moment.'),
};

function rowsText(rows: number): string {
  if (rows < 0) return t('not counted yet');
  if (rows === 0) return t('no rows');
  return t('about {n} row|about {n} rows', { n: rows });
}

/** The share of the allowance the files and the database take, as a meter with both parts. */
function Allowance({ usage, noBuilder }: { usage: WorkspaceUsage; noBuilder: boolean }) {
  const dbPresent = usage.databasePresent !== false;
  const dbBytes = dbPresent ? usage.database : 0;
  const used = usage.files + dbBytes;
  const part = (bytes: number) => `${Math.min(100, (bytes / Math.max(1, usage.limit)) * 100)}%`;
  return (
    <section className="allowance" data-testid="allowance" data-over={usage.over ? '' : undefined} aria-label={t('Allowance')}>
      <div className="allowance-head">
        <span>{t('Files and database')}</span>
        <strong>{t('{used} of {max}', { used: sizeText(used), max: sizeText(usage.limit) })}</strong>
      </div>
      <div className="allowance-meter" role="meter" aria-label={t('Files and database of the allowance')} aria-valuemin={0} aria-valuemax={usage.limit} aria-valuenow={used}>
        <span className="allowance-database" style={{ width: part(dbBytes) }} />
        <span className="allowance-files" style={{ width: part(usage.files) }} />
      </div>
      <p className="allowance-legend">
        <span className="allowance-key allowance-key-database" aria-hidden="true" />{' '}
        {dbPresent ? t('Database {size}', { size: sizeText(usage.database) }) : t('No database yet')}
        <span className="allowance-key allowance-key-files" aria-hidden="true" /> {t('Files {size}', { size: sizeText(usage.files) })}
      </p>
      {usage.over && (
        <p className="allowance-over" role="status">
          <WarningIcon size={13} />
          <span>
            {noBuilder
              ? t('Your space for files and the database is full. Scripts that write files and jobs wait until there is room again.')
              : t('Your space for files and the database is full. Scripts that write files and jobs wait until there is room again; ask the builder what can go.')}
          </span>
        </p>
      )}
    </section>
  );
}

export function DatabaseSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const [info, setInfo] = useState<DbResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const online = state.board?.workspace?.online ?? false;
  // The look at the database wakes a sleeping workspace and waits for it, and says so.
  const waking = isWaking(state.board?.workspace);
  const failed = wakeFailure(state.board?.workspace) !== null;
  // The board is on the hub: there is no workspace, nor its database.
  const noWorkspace = state.workspaceMode === 'hub';

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setInfo(await client.loadDatabase());
    } catch (failure) {
      setError(failure instanceof HubError && failure.code === 'too_many_requests' ? t('Asked often just now. Try again in a minute.') : t("Can't reach the server. Check your connection."));
    } finally {
      setBusy(false);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load, online]);

  // What the settings' list shows, until this answer is there.
  const known = useKept(kept('GET /api/me/storage')).value;
  const usage = info?.usage ?? known?.workspace ?? null;
  return (
    <div className="settings-body database-settings" data-testid="database">
      {usage && <Allowance usage={usage} noBuilder={state.noBuilder} />}
      {!info && !error && (busy && waking ? <WaitingForWorkspace /> : busy ? <p className="share-hint">{t('Looking at the database…')}</p> : <LoadingRows />)}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {info?.reason && (
        <div className="dialog-notice database-reason" role="status" data-reason={info.reason}>
          <span>
            {info.reason === 'workspace_offline' && noWorkspace
              ? t("No database yet: it comes with your own AI.")
              : info.reason === 'workspace_offline' && failed
                ? notWokenSentence()
                : REASONS[info.reason]()}
          </span>
          {(info.reason === 'unavailable' || info.reason === 'workspace_offline') && !noWorkspace && (
            <button type="button" className="button button-small" disabled={busy} onClick={() => void load()}>
              {busy ? <SpinnerIcon size={12} /> : <ReloadIcon size={12} />} {t('Try again')}
            </button>
          )}
        </div>
      )}
      {info?.tables && (
        <>
          <div className="database-summary">
            <p>
              <strong>{info.present === false ? t('No database yet') : info.tables.length === 0 ? t('No tables yet') : t('Tables')}</strong>
            </p>
            <button type="button" className="button button-small" disabled={busy} onClick={() => void load()}>
              {busy ? <SpinnerIcon size={12} /> : <ReloadIcon size={12} />} {t('Refresh')}
            </button>
          </div>
          {info.tables.length === 0 ? (
            <div className="routines-empty database-empty">
              <p>
                {info.present === false
                  ? t('No database yet. It is made the first time the builder or a script of a tile uses it; until then nothing is stored in it.')
                  : state.noBuilder
                    ? t('No tables yet. The scripts of tiles make them.')
                    : t('Ask the builder for what you want to keep over time, such as every run with its records; its scripts make the tables.')}
              </p>
            </div>
          ) : (
            <ul className="database-tables" aria-label={t('Tables')}>
              {info.tables.map((table) => (
                <li key={table.name} className="database-table" data-table={table.name}>
                  <div className="database-table-head">
                    <code className="database-table-name">{table.name}</code>
                    <span className="database-table-size">{rowsText(table.rows)}</span>
                    <span className="database-table-size">{sizeText(table.bytes)}</span>
                  </div>
                  <p role="group" className="field-hint database-names" aria-label={t('Columns of {table}', { table: table.name })}>
                    {table.columns.map((column) => column.name).join(', ')}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {/* Loaded on their own, also when the workspace has no database. */}
      <AssistantTables state={state} client={client} />
      <KeptOriginals state={state} client={client} />
      <GivenFiles state={state} client={client} />
    </div>
  );
}

/** Where a given file is: in the chat (until when), or a picture of a tile. */
function placeOf(file: GivenFileInfo): string {
  if (file.kind === 'widget') return t('picture "{key}" of the tile {widget}', { key: file.key ?? '', widget: file.widget ?? '' });
  if (file.expired) return t('in the chat, removed after 30 days');
  return t('in the chat, until {date}', { date: file.expiresAt ? new Date(file.expiresAt).toLocaleDateString() : '' });
}

/** The files given to the person, how much of their room they take, and deleting one. */
function GivenFiles({ state, client }: { state: ClientState; client: BoardClient }) {
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void client.loadGivenFiles();
  }, [client]);
  const given = state.givenFiles;
  // Nothing was given yet: nothing to show, and nothing to do here.
  if (given?.files.length === 0 && !error) return null;
  const remove = async (file: GivenFileInfo) => {
    setDeleting(file.id);
    setError(null);
    try {
      await client.deleteGivenFile(file.id);
    } catch {
      setError(t("Can't reach the server. Check your connection."));
    } finally {
      setDeleting(null);
    }
  };
  return (
    <section className="given-files" data-testid="given-files" aria-label={t('Files given to you')}>
      <div className="database-summary">
        <WithHint about={t('Files given to you')} hint={t('Deleting a file takes it out of the chat or the tile for good; a file of the chat goes by itself after 30 days.')}>
          <strong>{t('Files given to you')}</strong>
        </WithHint>
        {given && littleLeft(given.kept, given.limit) && <span className="database-table-size">{t('{used} of {max}', { used: sizeText(given.kept), max: sizeText(given.limit) })}</span>}
      </div>
      {given && (
        <ul className="given-files-list">
          {given.files.map((file) => (
            <li key={file.id} className="given-file" data-file={file.id}>
              <span className="given-file-icon" aria-hidden="true">
                {file.picture ? <ImageIcon size={13} /> : <FileIcon size={13} />}
              </span>
              <span className="given-file-name" title={file.name}>
                {file.name}
              </span>
              <span className="given-file-where">{placeOf(file)}</span>
              <span className="given-file-where">{sizeText(file.size)}</span>
              <button
                type="button"
                className="button button-small button-quiet"
                disabled={deleting !== null}
                aria-label={t('Delete {name}', { name: file.name })}
                onClick={() => void remove(file)}
              >
                {deleting === file.id ? <SpinnerIcon size={12} /> : <TrashIcon size={12} />} {t('Delete')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
