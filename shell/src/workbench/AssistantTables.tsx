// The tables that the assistant may write: what is asked, what the person allowed, and what the workspace confirmed. A
// question shows what the workspace said of the table, and the yes sends exactly that back (the hub refuses it when the
// question changed meanwhile). What the workspace has not confirmed yet is said so.

import { useAction } from '../action.ts';
import { WarningIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { HubError } from '../request.ts';
import type { AssistantGrant, TableFacts } from '../server/index.ts';
import { allowAssistant, databaseError, declineAssistant, loadGrants, takeBackFromAssistant, useLookedUp, useTablesAndKeptStamp } from './database.ts';
import { useSurroundings } from './surroundings.ts';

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
  no_database: () => t('There is no database yet; it holds once there is one.'),
  database_starting: () => t('The database is starting; it holds once it is ready.'),
  over_allowance: () => t('Your space is full; the assistant writes nothing until there is room again.'),
  failed: () => t('The change could not be applied.'),
  invalid: () => t('The change could not be applied.'),
};

const answerError = (error: unknown): string =>
  error instanceof HubError && error.code === 'question_changed' ? t('The question changed while it was shown. Look at it again before you answer.') : databaseError(error);

export function AssistantTables() {
  const stamp = useTablesAndKeptStamp();
  const { workspace } = useSurroundings();
  const { value: view, error: failed, again } = useLookedUp(loadGrants, `${stamp} ${workspace?.online}`);
  const answer = useAction(answerError);
  const act = (table: string, action: () => Promise<void>) => void answer.run(action, table).then(again);
  const error = answer.error ?? failed;
  if (!view || (view.grants.length === 0 && !error)) return null;
  const unconfirmed = view.confirmed < view.version;
  return (
    <section className="database-section" data-testid="assistant-tables" aria-label={t('Tables the assistant may write')}>
      <h3 className="settings-heading">{t('Tables the assistant may write')}</h3>
      {unconfirmed && (
        <p className="field-hint" role="status" data-unconfirmed="">
          {t('Your AI has not confirmed the last change yet; it takes effect once it is back.')}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="database-tables">
        {view.grants.map((grant) => (
          <Grant key={grant.table} grant={grant} unconfirmed={unconfirmed} busy={answer.busy === grant.table} act={act} />
        ))}
      </ul>
    </section>
  );
}

interface GrantProps {
  grant: AssistantGrant;
  busy: boolean;
  act: (table: string, action: () => Promise<void>) => void;
}

function Grant({ grant, unconfirmed, busy, act }: GrantProps & { unconfirmed: boolean }) {
  return (
    <li className="database-table database-grant" data-grant={grant.table}>
      <div className="database-table-head">
        <code className="database-table-name">{grant.table}</code>
      </div>
      {grant.privileges.length > 0 && (
        <p className="field-hint" data-held={grant.held === null ? 'unknown' : String(grant.held)}>
          {grant.held === true
            ? t('The assistant may {rights} here.', { rights: rightsText(grant.privileges) })
            : grant.held === false
              ? (NOT_HELD[grant.reason ?? 'failed'] ?? NOT_HELD.failed!)()
              : unconfirmed
                ? t('Not confirmed yet.')
                : t('The assistant may {rights} here.', { rights: rightsText(grant.privileges) })}
        </p>
      )}
      {grant.wants && grant.wants.length > 0 && grant.wantsOid !== null && <Question grant={grant} busy={busy} act={act} />}
      {grant.privileges.length > 0 && (
        <div className="database-grant-actions">
          <button type="button" className="button button-small" disabled={busy} onClick={() => act(grant.table, () => takeBackFromAssistant(grant.table))}>
            {t('Take back')}
          </button>
        </div>
      )}
    </li>
  );
}

/** What the builder asks for the assistant, with what the person needs to see of the table. */
function Question({ grant, busy, act }: GrantProps) {
  const { table, facts, previousFacts } = grant;
  return (
    <div className="database-grant-question" role="group" aria-label={t('Question about {table}', { table })}>
      <p>{t('The builder asks that the assistant may {rights} in this table.', { rights: rightsText(grant.wants ?? []) })}</p>
      {previousFacts && <Changed before={previousFacts.columns ?? []} now={facts?.columns ?? []} />}
      {facts?.columns && facts.columns.length > 0 && (
        <ul className="database-columns" aria-label={t('Columns of {table}', { table })}>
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
          onClick={() => act(table, () => allowAssistant(grant))}
        >
          {t('Allow')}
        </button>
        <button type="button" className="button button-small" disabled={busy} onClick={() => act(table, () => declineAssistant(table))}>
          {t('Decline')}
        </button>
      </div>
    </div>
  );
}

/** What changed in a table's columns since the person allowed it, column by column. */
function Changed({ before, now }: Record<'before' | 'now', NonNullable<TableFacts['columns']>>) {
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
