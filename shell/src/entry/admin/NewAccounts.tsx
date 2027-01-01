// Settings, "New accounts", for administrators: how new accounts come (registration, read only: the server's environment
// sets it), the places of the server, whether new accounts get the builder, a new invitation with a note only the
// administrators see, and the invitations there are. Nothing about the accounts that exist: that is Accounts.tsx. The
// list follows the `invitations` event.

import { useId, useState } from 'react';
import { useAction, type Action } from '../../parts/action.ts';
import { littleLeft, WithHint } from '../../parts/Hint.tsx';
import { SpinnerIcon } from '../../parts/icons.tsx';
import { hasBoards } from '../../parts/has-boards.ts';
import { useUnsaved } from '../../parts/settings-foot.tsx';
import { LoadingRows } from '../../parts/Skeleton.tsx';
import { SwitchRow } from '../../parts/SwitchRow.tsx';
import { useNow } from '../../parts/hooks.ts';
import { t } from '../../i18n/index.ts';
import { ask, askOnce, kept, useLoaded, type NewInvitation, type Places, type Registration } from '../../server/index.ts';
import { NOTE_MAX } from '../../shared/index.ts';
import { errorText, placesText, registrationText } from './invitation-words.ts';
import { Ended, NewLink, UsedRow, WaitingRow } from './Invitations.tsx';

const newAccounts = kept('GET /api/admin/new-accounts');

/** Whether persons who join from now on start with the builder. */
function BuilderSwitch({ on }: { on: boolean }) {
  const { busy, error, run } = useAction(errorText);
  return (
    <section className="settings-section" data-testid="new-builder">
      <SwitchRow
        label={t('New accounts get the builder')}
        hint={t('Off: everyone who joins from now on starts with the assistant only. Existing accounts keep what they have.')}
        checked={on}
        busy={busy !== null}
        onChange={(builder) => void run(async () => newAccounts.put(await ask('PUT /api/admin/new-accounts', { body: { builder } })))}
      />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

interface FormProps {
  /** Null where nobody needs one: on a server without boards. */
  places: Places | null;
  registration: Registration;
  busy: string | null;
  run: Action['run'];
  /** The link just made is in the hub's answer only: it is shown here once. */
  made: NewInvitation | null;
  onMade: (made: NewInvitation) => void;
}

function NewInvitationForm({ places, registration, busy, run, made, onMade }: FormProps) {
  const [note, setNote] = useState('');
  const noteId = useId();
  useUnsaved(!busy && note !== '');
  const full = places !== null && places.left < 1;
  const make = () =>
    run(async () => {
      const answer = await askOnce('POST /api/admin/invitations', { body: { note } });
      void newAccounts.load();
      onMade(answer);
      setNote('');
    }, 'make');
  return (
    <section className="settings-section">
      <WithHint
        about={t('New invitation')}
        hint={
          <>
            <p>{registrationText(registration)}</p>
            {places && <p data-testid="places-text">{placesText(places)}</p>}
            <p>{t('Only you see this note. It helps you remember whom you sent the link to.')}</p>
          </>
        }
      >
        <h3 className="settings-heading">{t('New invitation')}</h3>
      </WithHint>
      <form
        className="field"
        onSubmit={(event) => {
          event.preventDefault();
          if (!full && busy === null) void make();
        }}
      >
        <label className="field-label" htmlFor={noteId}>
          {t('Who is it for?')}
        </label>
        <div className="inline-form">
          <input
            id={noteId}
            className="input"
            placeholder={t('For example: Anna, climbing club')}
            maxLength={NOTE_MAX}
            autoComplete="off"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <button type="submit" className="button button-primary" disabled={full || busy !== null}>
            {busy === 'make' && <SpinnerIcon size={12} />}
            {t('Create invitation')}
          </button>
        </div>
        {places && !full && littleLeft(places.total - places.left, places.total) && <p className="field-hint">{t('{left} of {total} left', { left: places.left, total: places.total })}</p>}
        {full && (
          <p className="dialog-notice" role="status" data-testid="invitations-full">
            {t('All {total} places are taken. A place becomes free when a waiting invitation is withdrawn or runs out, or when the workspace of a deleted account is removed.', { total: places.total })}
          </p>
        )}
      </form>
      {made && <NewLink made={made} />}
    </section>
  );
}

export function NewAccountsSettings() {
  const { value: data, error: notLoaded } = useLoaded(newAccounts);
  const { busy, error: refused, run } = useAction(errorText);
  const [made, setMade] = useState<NewInvitation | null>(null);
  const now = useNow(60_000);

  if (!data) {
    return notLoaded ? <p className="share-hint settings-body">{errorText(notLoaded)}</p> : <LoadingRows />;
  }
  const { places, registration, invitations } = data;
  const closed = registration === 'closed';
  const waiting = invitations.filter((i) => i.state === 'open');
  const used = invitations.filter((i) => i.state === 'used');
  const ended = invitations.filter((i) => i.state === 'withdrawn' || i.state === 'expired');

  const error = refused ?? (notLoaded === null ? null : errorText(notLoaded));

  return (
    <div className="settings-body new-accounts">
      {closed && (
        <p className="dialog-notice" role="status" data-testid="invitations-closed">
          {registrationText(registration)}
        </p>
      )}

      {hasBoards && <BuilderSwitch on={data.builder} />}

      {!closed && (
        <NewInvitationForm places={places} registration={registration} busy={busy} run={run} made={made} onMade={setMade} />
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {waiting.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('Waiting')}</h3>
          <ul className="inv-list" aria-label={t('Waiting invitations')}>
            {waiting.map((invitation) => (
              <WaitingRow
                key={invitation.id}
                invitation={invitation}
                busy={busy === invitation.id}
                onWithdraw={() =>
                  void run(async () => {
                    await ask('DELETE /api/admin/invitations/{id}', { id: invitation.id });
                    await newAccounts.load();
                    if (made?.invitation.id === invitation.id) setMade(null);
                  }, invitation.id)
                }
              />
            ))}
          </ul>
        </section>
      )}

      {used.length > 0 && (
        <section className="settings-section">
          <h3 className="settings-heading">{t('Used')}</h3>
          <ul className="inv-list" aria-label={t('Used invitations')}>
            {used.map((invitation) => (
              <UsedRow key={invitation.id} invitation={invitation} now={now} />
            ))}
          </ul>
        </section>
      )}

      {ended.length > 0 && <Ended invitations={ended} />}
    </div>
  );
}
