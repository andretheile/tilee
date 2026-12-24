// A part of the settings' Database view: the tables the assistant may write and
// the kept originals, each loaded on its own, apart from the look at the database, so that
// both are there also when the workspace has no database. The question shows what the workspace said
// of the table, and the yes sends exactly that back (the hub refuses it when the question changed
// meanwhile). What the workspace has not confirmed yet is said so. Kept originals come in pages,
// several can be removed at once, and their checksums are computed again only when asked.

import { useCallback, useEffect, useState } from 'react';
import type { AssistantDbGrant, AssistantGrantsResponse, KeptFileInfo, KeptResponse } from '../shared/index.ts';
import { HubError, type BoardClient, type ClientState } from '../client.ts';
import { formatDate, t } from '../i18n/index.ts';
import { sizeText } from './AccountMenu.tsx';
import { ReloadIcon, SpinnerIcon, WarningIcon } from './icons.tsx';

const RIGHTS: Record<string, () => string> = {
  insert: () => t('add rows'),
  update: () => t('change rows'),
  delete: () => t('delete rows'),
};
const rightsText = (rights: readonly string[]) => rights.map((r) => RIGHTS[r]?.() ?? r).join(', ');

/** Why something the person allowed does not hold in the workspace. */
const NOT_HELD: Record<string, () => string> = {
  gone: () => t('The table is no longer there.'),
  changed: () => t('The table is another one now than the one you allowed; the builder asks again.'),
  not_a_table: () => t('It is not a plain table, so it cannot be opened.'),
  has_rule: () => t('It has a rule, whose action would run with more rights, so it cannot be opened.'),
  has_children: () => t('Tables are below it, which would be written through it, so it cannot be opened.'),
  cascade: () => t('Another table changes with it; allow that table for the same too, or neither is opened.'),
  no_database: () => t('The workspace has no database yet; it holds once there is one.'),
  database_starting: () => t('The database is starting; it holds once it is ready.'),
  over_allowance: () => t('The workspace is over its allowance; the assistant writes nothing until there is room again.'),
  failed: () => t('The workspace could not apply it.'),
  invalid: () => t('The workspace could not apply it.'),
};

const failure = (error: unknown) =>
  error instanceof HubError && error.code === 'too_many_requests' ? t('Asked often just now. Try again in a minute.') : error instanceof HubError ? error.message : t("Can't reach the hub. Check your connection and try again.");

/** The tables the assistant may write, what is asked, and what the workspace confirmed. */
export function AssistantTables({ state, client }: { state: ClientState; client: BoardClient }) {
  const [view, setView] = useState<AssistantGrantsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await client.loadAssistantGrants());
    } catch (e) {
      setError(failure(e));
    }
  }, [client]);
  useEffect(() => {
    void load();
  }, [load, state.tablesAndKeptStamp, state.board?.workspace?.online]);

  const act = async (table: string, fn: () => Promise<unknown>) => {
    setActing(table);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof HubError && e.code === 'question_changed' ? t('The question changed while it was shown. Look at it again before you answer.') : failure(e));
    } finally {
      setActing(null);
      await load();
    }
  };

  if (!view || (view.grants.length === 0 && !error)) return null;
  const unconfirmed = view.confirmed < view.version;
  return (
    <section className="database-section" data-testid="assistant-tables" aria-label={t('Tables the assistant may write')}>
      <p className="database-summary">
        <strong>{t('Tables the assistant may write')}</strong>
      </p>
      {unconfirmed && (
        <p className="field-hint" role="status" data-unconfirmed="">
          {t('Your workspace has not confirmed the last change yet; it applies it when it is connected.')}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="database-tables">
        {view.grants.map((grant) => (
          <Grant key={grant.table} grant={grant} unconfirmed={unconfirmed} busy={acting === grant.table} act={act} client={client} />
        ))}
      </ul>
    </section>
  );
}

function Grant({ grant, unconfirmed, busy, act, client }: { grant: AssistantDbGrant; unconfirmed: boolean; busy: boolean; act: (table: string, fn: () => Promise<unknown>) => Promise<void>; client: BoardClient }) {
  const facts = grant.facts;
  return (
    <li className="database-table database-grant" data-grant={grant.table}>
      <div className="database-table-head">
        <code className="database-table-name">{grant.table}</code>
        {grant.privileges.length > 0 && <span className="database-table-size">{rightsText(grant.privileges)}</span>}
      </div>
      {grant.privileges.length > 0 && (
        <p className="field-hint" data-held={grant.held === null ? 'unknown' : String(grant.held)}>
          {grant.held === true
            ? t('The assistant may {rights} here.', { rights: rightsText(grant.privileges) })
            : grant.held === false
              ? (NOT_HELD[grant.reason ?? 'failed'] ?? NOT_HELD.failed!)()
              : unconfirmed
                ? t('Not confirmed by your workspace yet.')
                : t('The assistant may {rights} here.', { rights: rightsText(grant.privileges) })}
        </p>
      )}
      {grant.wants && grant.wants.length > 0 && grant.wantsOid !== null && (
        <div className="database-grant-question" role="group" aria-label={t('Question about {table}', { table: grant.table })}>
          <p>{t('The builder asks that the assistant may {rights} in this table.', { rights: rightsText(grant.wants) })}</p>
          {grant.previousFacts && <Changed before={grant.previousFacts.columns ?? []} now={facts?.columns ?? []} />}
          {facts?.columns && facts.columns.length > 0 && (
            <ul className="database-columns" aria-label={t('Columns of {table}', { table: grant.table })}>
              {facts.columns.map((column) => (
                <li key={column.name}>
                  <span className="database-column-name">{column.name}</span>
                  <span className="database-column-type">{column.type}</span>
                </li>
              ))}
            </ul>
          )}
          {facts?.cascades?.map((k) => (
            <p key={`${k.from}-${k.on}`} className="database-kept-warning">
              <WarningIcon size={13} />
              <span>
                {k.on === 'delete'
                  ? t('Deleting a row here changes rows of {other} too; allow {other} for the same, or neither is opened.', { other: k.from })
                  : t('Changing a row here changes rows of {other} too; allow {other} for the same, or neither is opened.', { other: k.from })}
              </span>
            </p>
          ))}
          {facts && ((facts.rules ?? 0) > 0 || (facts.children?.length ?? 0) > 0 || (facts.kind && facts.kind !== 'table')) && (
            <p className="database-kept-warning">
              <WarningIcon size={13} />
              <span>{t('This table has a rule, tables below it, or is not a plain table: it would not be opened.')}</span>
            </p>
          )}
          <div className="database-grant-actions">
            <button
              type="button"
              className="button button-small button-primary"
              disabled={busy}
              onClick={() => void act(grant.table, () => client.approveAssistantGrant(grant.table, { privileges: grant.wants!, oid: grant.wantsOid!, digest: grant.wantsDigest! }))}
            >
              {t('Allow')}
            </button>
            <button type="button" className="button button-small" disabled={busy} onClick={() => void act(grant.table, () => client.declineAssistantGrant(grant.table))}>
              {t('Decline')}
            </button>
          </div>
        </div>
      )}
      {grant.privileges.length > 0 && (
        <div className="database-grant-actions">
          <button type="button" className="button button-small" disabled={busy} onClick={() => void act(grant.table, () => client.revokeAssistantGrant(grant.table))}>
            {t('Take back')}
          </button>
        </div>
      )}
    </li>
  );
}

/** What changed in a table's columns since the person allowed it, column by column. */
function Changed({ before, now }: { before: Array<{ name: string; type: string }>; now: Array<{ name: string; type: string }> }) {
  const was = new Map(before.map((c) => [c.name, c.type]));
  const is = new Map(now.map((c) => [c.name, c.type]));
  const lines: string[] = [];
  for (const [name, type] of is) {
    if (!was.has(name)) lines.push(t('{column} ({type}) is new', { column: name, type }));
    else if (was.get(name) !== type) lines.push(t('{column} was {before} and is {type} now', { column: name, before: was.get(name)!, type }));
  }
  for (const name of was.keys()) if (!is.has(name)) lines.push(t('{column} is gone', { column: name }));
  return (
    <div className="database-kept-warning" role="status">
      <WarningIcon size={13} />
      <span>
        {t('The table changed since you allowed it, so you are asked again:')} {lines.join('; ') || t('its columns are in another order')}
      </span>
    </div>
  );
}

const PAGE = 50;
const KEPT_REASONS: Record<NonNullable<KeptResponse['reason']>, () => string> = {
  workspace_offline: () => t('Your workspace is offline. Start it to see its kept originals.'),
  not_protected: () => t('Your workspace does not run with separate users yet, so it keeps no originals.'),
  no_file_space: () => t('Your workspace has no file space, so it keeps no originals.'),
  unavailable: () => t('The workspace did not answer just now. Try again in a moment.'),
};

function statusText(file: KeptFileInfo): string {
  if (file.status === 'changed') return t('Changed since it was kept');
  if (file.status === 'missing') return t('Missing from /files/kept/');
  if (file.status === 'ok') return t('Unchanged when checked on {date}', { date: formatDate(file.checkedAt ?? file.keptAt, { dateStyle: 'medium' }) });
  return t('Not checked since it was kept');
}

/** The kept originals, a page at a time. */
export function KeptOriginals({ state, client }: { state: ClientState; client: BoardClient }) {
  const [page, setPage] = useState<KeptResponse | null>(null);
  const [offset, setOffset] = useState(0);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setPage(await client.loadKept(offset, PAGE));
      setError(null);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }, [client, offset]);
  useEffect(() => {
    void load();
  }, [load, state.tablesAndKeptStamp, state.board?.workspace?.online]);
  // While a check of the checksums goes on, the list is asked again now and then.
  useEffect(() => {
    if (!page?.verifying) return;
    const timer = window.setTimeout(() => void load(), 4000);
    return () => window.clearTimeout(timer);
  }, [page, load]);

  if (!page) return error ? <p className="form-error" role="alert">{error}</p> : null;
  if (!page.available) {
    if (page.reason === 'not_protected' || page.reason === 'no_file_space') return null;
    return (
      <section className="database-section" data-testid="kept" aria-label={t('Kept originals')}>
        <p className="database-summary">
          <strong>{t('Kept originals')}</strong>
        </p>
        <div className="dialog-notice database-reason" role="status" data-reason={page.reason ?? ''}>
          <span>{KEPT_REASONS[page.reason ?? 'unavailable']()}</span>
          <button type="button" className="button button-small" disabled={busy} onClick={() => void load()}>
            {busy ? <SpinnerIcon size={12} /> : <ReloadIcon size={12} />} {t('Try again')}
          </button>
        </div>
      </section>
    );
  }
  if (page.total === 0 && page.unrecorded === 0) return null;
  const toggle = (ref: string) => {
    const next = new Set(chosen);
    if (next.has(ref)) next.delete(ref);
    else next.add(ref);
    setChosen(next);
    setConfirming(false);
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const done = await client.removeKept([...chosen]);
      if (done.failed.length) setError(t('{n} could not be removed.|{n} could not be removed.', { n: done.failed.length }));
      setChosen(new Set());
      setConfirming(false);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
      await load();
    }
  };
  const verify = async () => {
    setError(null);
    try {
      await client.verifyKept();
    } catch (e) {
      setError(failure(e));
    }
    await load();
  };
  return (
    <section className="database-section" data-testid="kept" aria-label={t('Kept originals')}>
      <div className="database-summary">
        <p>
          <strong>{t('{n} kept original|{n} kept originals', { n: page.total })}</strong>
          <span> {t('· {size} in all', { size: sizeText(page.bytes) })}</span>
        </p>
        <button type="button" className="button button-small" disabled={busy || page.verifying} onClick={() => void verify()}>
          {page.verifying ? <SpinnerIcon size={12} /> : <ReloadIcon size={12} />} {page.verifying ? t('Checking the checksums…') : t('Check the checksums')}
        </button>
      </div>
      <p className="field-hint">{t('Scripts and jobs keep originals here with bin/board file keep; nothing in the workspace can change or remove them. Only you remove them, here.')}</p>
      {page.lastCheck && (page.lastCheck.changed > 0 || page.lastCheck.missing > 0) && (
        <p className="database-kept-warning" role="alert">
          <WarningIcon size={13} />
          <span>{t('The last check found {n} original changed or missing.|The last check found {n} originals changed or missing.', { n: page.lastCheck.changed + page.lastCheck.missing })}</span>
        </p>
      )}
      {page.unrecorded > 0 && <p className="field-hint">{t('{n} file in the folder is not in its ledger (put there by hand, as by a restore).|{n} files in the folder are not in its ledger (put there by hand, as by a restore).', { n: page.unrecorded })}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="database-tables" aria-label={t('Kept originals')}>
        {page.files.map((file) => (
          <li key={`${file.widget}/${file.name}`} className="database-table database-kept-file" data-kept={`${file.widget}/${file.name}`} data-status={file.status}>
            <label className="database-table-head">
              <input type="checkbox" checked={chosen.has(`${file.widget}/${file.name}`)} onChange={() => toggle(`${file.widget}/${file.name}`)} disabled={busy} />
              <code className="database-table-name">{`${file.widget}/${file.name}`}</code>
              <span className="database-table-size">{sizeText(file.bytes)}</span>
            </label>
            <p className={file.status === 'changed' || file.status === 'missing' ? 'database-kept-warning' : 'field-hint'}>{statusText(file)}</p>
          </li>
        ))}
      </ul>
      <div className="database-grant-actions">
        {page.total > PAGE && (
          <>
            <button type="button" className="button button-small" disabled={busy || offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              {t('Back')}
            </button>
            <span className="field-hint">{t('{from} to {to} of {total}', { from: offset + 1, to: Math.min(offset + PAGE, page.total), total: page.total })}</span>
            <button type="button" className="button button-small" disabled={busy || offset + PAGE >= page.total} onClick={() => setOffset(offset + PAGE)}>
              {t('Continue')}
            </button>
          </>
        )}
        {chosen.size > 0 &&
          (confirming ? (
            <>
              <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => void remove()}>
                {t('Remove {n} for good|Remove {n} for good', { n: chosen.size })}
              </button>
              <button type="button" className="button button-small" disabled={busy} onClick={() => setConfirming(false)}>
                {t('Cancel')}
              </button>
            </>
          ) : (
            <button type="button" className="button button-small" disabled={busy} onClick={() => setConfirming(true)}>
              {t('Remove {n} selected|Remove {n} selected', { n: chosen.size })}
            </button>
          ))}
      </div>
    </section>
  );
}
