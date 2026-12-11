// Server mode: "Messages outside the board" in the settings. The server
// may have a Telegram bot and mail; each account switches them on for itself. Telegram is paired with
// a code that is shown here once (kept in this part of the page only, never in the client's state or
// the browser's storage) and is good for 10 minutes; mail needs a confirmed address. Before anything
// is switched on, the page says what passes through that service, what the board sends there, and
// how to switch it off.

import { useEffect, useId, useState } from 'react';
import type { ChannelsResponse, TelegramPairingResponse } from '@tilee/hub/shared';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, relativeTime, useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { CheckIcon, ExternalIcon, SpinnerIcon, TrashIcon } from './icons.tsx';
import { settingsPlace } from '../settings-place.ts';

export function ChannelsSettings({ state, client }: { state: ClientState; client: BoardClient }) {
  const channels = state.channels;
  useEffect(() => {
    void client.loadChannels();
  }, [client]);
  if (!channels) return <p className="share-hint settings-body">{t('Loading…')}</p>;
  return (
    <div className="settings-body channels-settings" data-testid="channels-settings">
      <p className="secret-note">
        {t('Besides the board, your assistant can reach you here. Only three things are ever sent: the answers to what you write from there, the results of the routines you choose in the routines panel, and what the assistant sends on purpose, where you allow it below.')}
      </p>
      {!channels.telegram && !channels.mail && <p className="field-hint">{t('This server has no way to reach you outside the board yet: its administrator can set up a Telegram bot or mail.')}</p>}
      {channels.telegram && <TelegramPart telegram={channels.telegram} perDay={channels.perDay} client={client} />}
      {channels.mail && <MailPart mail={channels.mail} perDay={channels.perDay} client={client} />}
    </div>
  );
}

function AssistantSwitch({ on, onChange, busy }: { on: boolean; onChange: (on: boolean) => void; busy: boolean }) {
  return (
    <label className="page-switch">
      <span className="switch">
        <input type="checkbox" aria-label={t('Also when the assistant wants to tell me something')} checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span />
      </span>
      <span className="page-switch-text">
        <span className="page-switch-name">{t('Also when the assistant wants to tell me something')}</span>
        <span className="page-switch-hint">{t('Such as a cancelled train or a reminder you asked for. It stands on the board too.')}</span>
      </span>
    </label>
  );
}

function TelegramPart({ telegram, perDay, client }: { telegram: NonNullable<ChannelsResponse['telegram']>; perDay: number; client: BoardClient }) {
  const id = useId();
  const now = useNow(30_000);
  // The code just made: shown here, and gone when this part of the page closes or the chat is paired.
  const [made, setMade] = useState<TelegramPairingResponse | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (step: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };
  const open = made && !telegram.paired && Date.parse(made.expiresAt) > now ? made : null;
  const bot = telegram.bot ? `@${telegram.bot}` : t('the bot of this server');
  return (
    <section className="settings-section" aria-labelledby={id} data-testid="telegram-channel" data-state={telegram.paired ? 'paired' : open ? 'pairing' : 'unpaired'}>
      <h3 className="settings-heading" id={id}>
        {t('Telegram')}
        {telegram.paired && <span className="settings-value">{t('{n} of {max} today', { n: telegram.sentToday, max: perDay })}</span>}
      </h3>
      {/* What passes through Telegram, what the board sends there, and how it is switched off. */}
      <p className="field-hint">
        {t('What you and your assistant write there passes through Telegram’s servers. The board sends there only the answers to what you write there, the results of routines you choose, and what the assistant tells you if you allow it; at most {max} messages a day. Unpair here to switch it off.', { max: perDay })}
      </p>
      {telegram.paired ? (
        <>
          <p className="secret-meta" title={telegram.since ? fullTime(telegram.since) : undefined}>
            <CheckIcon size={12} /> {t('Paired with a chat {when}. What you write to {bot} there goes to your assistant.', { when: telegram.since ? relativeTime(telegram.since, now) : '', bot })}
          </p>
          {telegram.topics && <p className="field-hint">{t('Each of your tile chats has a topic of its own there; what you write in General goes to the assistant of your board.')}</p>}
          <AssistantSwitch on={telegram.assistant} busy={busy} onChange={(on) => void act(() => client.setChannel('telegram', { assistant: on }))} />
          {confirm ? (
            <div className="secret-confirm" role="group" aria-label={t('Unpair Telegram?')}>
              <span>{t('Unpair? The board forgets the chat and sends nothing there any more. What was written stays in Telegram.')}</span>
              <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => void act(async () => { await client.unpairTelegram(); setConfirm(false); setMade(null); })}>
                {busy ? <SpinnerIcon size={12} /> : null} {t('Unpair')}
              </button>
              <button type="button" className="button button-small" disabled={busy} onClick={() => setConfirm(false)}>
                {t('Keep it')}
              </button>
            </div>
          ) : (
            <button type="button" className="button button-small button-danger" onClick={() => setConfirm(true)}>
              <TrashIcon size={12} /> {t('Unpair')}
            </button>
          )}
        </>
      ) : open ? (
        <div className="channel-pairing" role="status">
          <p>{t('Send this code to {bot} in Telegram within 10 minutes:', { bot })}</p>
          <p className="channel-code" data-testid="pairing-code">
            <code>{open.code}</code>
          </p>
          {open.link && (
            <a className="button button-small" href={open.link} target="_blank" rel="noopener noreferrer">
              <ExternalIcon size={12} /> {t('Open the chat in Telegram')}
            </a>
          )}
          <p className="field-hint">{t('This page shows when the chat is paired. A new code replaces this one.')}</p>
          <button type="button" className="button button-small" disabled={busy} onClick={() => void act(async () => setMade(await client.pairTelegram()))}>
            {t('New code')}
          </button>
        </div>
      ) : (
        <button type="button" className="button" disabled={busy} onClick={() => void act(async () => setMade(await client.pairTelegram()))}>
          {busy ? <SpinnerIcon size={14} /> : null} {t('Pair with Telegram')}
        </button>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function MailPart({ mail, perDay, client }: { mail: NonNullable<ChannelsResponse['mail']>; perDay: number; client: BoardClient }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = async (patch: { on?: boolean; assistant?: boolean }) => {
    setBusy(true);
    setError(null);
    try {
      await client.setChannel('mail', patch);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-section" aria-labelledby={id} data-testid="mail-channel" data-state={mail.on ? 'on' : 'off'}>
      <h3 className="settings-heading" id={id}>
        {t('Mail')}
        {mail.on && <span className="settings-value">{t('{n} of {max} today', { n: mail.sentToday, max: perDay })}</span>}
      </h3>
      <p className="field-hint">
        {t('What the board sends you by mail passes through your mail provider. It sends only the results of routines you choose and what the assistant tells you if you allow it; nothing you write by mail reaches the board. Switch it off here.')}
      </p>
      {mail.address ? (
        <>
          <label className="page-switch">
            <span className="switch">
              <input type="checkbox" aria-label={t('Mail to {address}', { address: mail.address })} checked={mail.on} disabled={busy} onChange={(e) => void set({ on: e.target.checked })} />
              <span />
            </span>
            <span className="page-switch-text">
              <span className="page-switch-name">{t('Mail to {address}', { address: mail.address })}</span>
            </span>
          </label>
          {mail.on && <AssistantSwitch on={mail.assistant} busy={busy} onChange={(on) => void set({ assistant: on })} />}
        </>
      ) : (
        <p className="secret-meta">{t('Confirm an e-mail address first, in {place}; then mail can be switched on here.', { place: settingsPlace('address') })}</p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
