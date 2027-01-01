// Telegram in Settings, Notifications: paired with a code that is shown here once and is good for 10 minutes, then the
// switches of what goes there, and "Unpair".

import { useState } from 'react';
import { useAction, type Action } from '../parts/action.ts';
import { WithHint } from '../parts/Hint.tsx';
import { CheckIcon, ExternalIcon, SpinnerIcon, TrashIcon } from '../parts/icons.tsx';
import { fullTime, useNow } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import type { TelegramChannel, TelegramPairingResponse } from '../server/index.ts';
import { AsksSwitch, AssistantSwitch, Way } from './ChannelParts.tsx';
import { pairTelegram, setTelegram, unpairTelegram } from './channels.ts';

export function TelegramPart({ telegram, perDay }: { telegram: TelegramChannel; perDay: number }) {
  const now = useNow(30_000);
  // The code just made: it is kept in this part of the page alone, and gone when that closes or the chat is paired.
  const [made, setMade] = useState<TelegramPairingResponse | null>(null);
  const action = useAction();
  const open = made && !telegram.paired && Date.parse(made.expiresAt) > now ? made : null;
  const bot = telegram.bot ? `@${telegram.bot}` : t('the bot of this server');
  const pair = () => void action.run(async () => setMade(await pairTelegram()));
  return (
    <Way
      testId="telegram-channel"
      state={telegram.paired ? 'paired' : open ? 'pairing' : 'unpaired'}
      name={t('Telegram')}
      hint={t('What you and your assistant write there passes through Telegram’s servers. The board only sends the answers to what you write there, the results of routines you choose, questions from people you share tiles with, and what the assistant tells you if you allow it. It sends at most {max} messages a day. Unpair here to switch it off.', { max: perDay })}
      sent={telegram.paired ? telegram.sentToday : null}
      perDay={perDay}
      error={action.error}
    >
      {telegram.paired ? (
        <Paired telegram={telegram} bot={bot} action={action} onUnpaired={() => setMade(null)} />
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
          <button type="button" className="button button-small" disabled={action.busy !== null} onClick={pair}>
            {t('New code')}
          </button>
        </div>
      ) : (
        <button type="button" className="button" disabled={action.busy !== null} onClick={pair}>
          {action.busy ? <SpinnerIcon size={14} /> : null} {t('Pair with Telegram')}
        </button>
      )}
    </Way>
  );
}

function Paired({ telegram, bot, action: { busy, run }, onUnpaired }: { telegram: TelegramChannel; bot: string; action: Action; onUnpaired: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const unpair = () =>
    void run(async () => {
      await unpairTelegram();
      setConfirm(false);
      onUnpaired();
    });
  return (
    <>
      <WithHint
        about={t('Paired with {bot}', { bot })}
        hint={
          <>
            <p>{t('What you write to {bot} there goes to your assistant.', { bot })}</p>
            {telegram.topics && <p>{t('When you open a tile chat, the bot asks you in General whether it should get its own topic there. What you write in General goes to your board’s assistant.')}</p>}
          </>
        }
      >
        <p className="secret-meta" title={telegram.since ? fullTime(telegram.since) : undefined}>
          <CheckIcon size={12} /> {t('Paired with {bot}', { bot })}
        </p>
      </WithHint>
      <AsksSwitch on={telegram.asks} busy={busy !== null} hint={t('With a button for each answer. The person who asks sees what you press.')} onChange={(asks) => void run(() => setTelegram({ asks }))} />
      <AssistantSwitch on={telegram.assistant} busy={busy !== null} onChange={(assistant) => void run(() => setTelegram({ assistant }))} />
      {confirm ? (
        <div className="secret-confirm" role="group" aria-label={t('Unpair Telegram?')}>
          <span>{t('Unpair? The board forgets the chat and sends nothing there any more. Messages already in Telegram stay there.')}</span>
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={unpair}>
            {busy ? <SpinnerIcon size={12} /> : null} {t('Unpair')}
          </button>
          <button type="button" className="button button-small" disabled={busy !== null} onClick={() => setConfirm(false)}>
            {t('Keep it')}
          </button>
        </div>
      ) : (
        <button type="button" className="button button-small button-danger" onClick={() => setConfirm(true)}>
          <TrashIcon size={12} /> {t('Unpair')}
        </button>
      )}
    </>
  );
}
