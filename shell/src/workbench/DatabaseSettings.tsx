// The database in the settings: the tables of the workspace's with their columns and sizes, and the allowance that the file
// space and the database share. It only shows: there is no way to type SQL here. The tables are asked of the runner when the
// view opens; the allowance is the runner's last report. Below them the tables that the assistant may write, the originals
// that are kept, and what the workspace gave the person, each loaded on its own.

import { ReloadIcon, SpinnerIcon, WarningIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { WaitingForWorkspace } from '../components/Waking.tsx';
import { session } from '../entry/index.ts';
import { notWokenSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { wakeFailure } from '../rules/workspace.ts';
import { useKept, type Database, type NoDatabase, type WorkspaceUsage } from '../server/index.ts';
import { sizeText } from '../words/storage.ts';
import { useWorkspace, useWaking } from '../workspace/index.ts';
import { AssistantTables } from './AssistantTables.tsx';
import { loadDatabase, storage, useLookedUp } from './database.ts';
import { GivenFiles } from './GivenFiles.tsx';
import { KeptOriginals } from './KeptOriginals.tsx';

const REASONS: Record<NoDatabase, () => string> = {
  no_workspace: () => t('No database yet: it comes with your own AI.'),
  not_protected: () => t('There is no database for tiles yet: this server needs an update first. Ask your administrator.'),
  no_database: () => t('There is no database for tiles yet: this server needs an update first. Ask your administrator.'),
  workspace_offline: () => t('Your AI is offline. You see what is in the database once it is back.'),
  unavailable: () => t('The database did not answer just now. Try again in a moment.'),
};

export function DatabaseSettings() {
  const workspace = useWorkspace();
  const reported = useKept(storage).value?.workspace;
  // The look at the database wakes a sleeping workspace and waits for it, and says so.
  const waking = useWaking();
  const { value: info, error, busy, again } = useLookedUp(loadDatabase, String(workspace?.online ?? false));
  const usage = info?.usage ?? reported;
  return (
    <div className="settings-body database-settings" data-testid="database">
      {usage && <Allowance usage={usage} />}
      {!info && !error && (busy && waking ? <WaitingForWorkspace /> : busy ? <p className="share-hint">{t('Looking at the database…')}</p> : <LoadingRows />)}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {info?.reason && <Why reason={info.reason} busy={busy} onAgain={again} />}
      {info?.tables && <Tables tables={info.tables} present={info.present !== false} busy={busy} onAgain={again} />}
      {/* Loaded on their own, also when the workspace has no database. */}
      <AssistantTables />
      <KeptOriginals />
      <GivenFiles />
    </div>
  );
}

/** The share of the allowance the files and the database take, as a meter with both parts. */
function Allowance({ usage }: { usage: WorkspaceUsage }) {
  const { noBuilder } = session.use();
  const dbPresent = usage.databasePresent;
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

/** Why nothing of the database is shown. */
function Why({ reason, busy, onAgain }: { reason: NoDatabase; busy: boolean; onAgain: () => void }) {
  const { onHub } = session.use();
  const workspace = useWorkspace();
  const away = reason === 'workspace_offline';
  // The board is on the hub: there is no workspace, nor its database.
  const text = away && onHub ? REASONS.no_workspace() : away && wakeFailure(workspace) !== null ? notWokenSentence() : REASONS[reason]();
  return (
    <div className="dialog-notice database-reason" role="status" data-reason={reason}>
      <span>{text}</span>
      {(reason === 'unavailable' || away) && !onHub && <LoadAgain words={t('Try again')} busy={busy} onAgain={onAgain} />}
    </div>
  );
}

function LoadAgain({ words, busy, onAgain }: { words: string; busy: boolean; onAgain: () => void }) {
  return (
    <button type="button" className="button button-small" disabled={busy} onClick={onAgain}>
      {busy ? <SpinnerIcon size={12} /> : <ReloadIcon size={12} />} {words}
    </button>
  );
}

function rowsText(rows: number): string {
  if (rows < 0) return t('not counted yet');
  if (rows === 0) return t('no rows');
  return t('about {n} row|about {n} rows', { n: rows });
}

/** The tables; `present`: there is a database. */
function Tables({ tables, present, busy, onAgain }: { tables: NonNullable<Database['tables']>; present: boolean; busy: boolean; onAgain: () => void }) {
  const { noBuilder } = session.use();
  return (
    <>
      <div className="database-summary">
        <p>
          <strong>{!present ? t('No database yet') : tables.length === 0 ? t('No tables yet') : t('Tables')}</strong>
        </p>
        <LoadAgain words={t('Refresh')} busy={busy} onAgain={onAgain} />
      </div>
      {tables.length === 0 ? (
        <div className="routines-empty database-empty">
          <p>
            {!present
              ? t('No database yet. It is made the first time the builder or a script of a tile uses it; until then nothing is stored in it.')
              : noBuilder
                ? t('No tables yet. The scripts of tiles make them.')
                : t('Ask the builder for what you want to keep over time, such as every run with its records; its scripts make the tables.')}
          </p>
        </div>
      ) : (
        <ul className="database-tables" aria-label={t('Tables')}>
          {tables.map((table) => (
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
  );
}
