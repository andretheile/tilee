// Mail in Settings, Notifications: it needs an address that the person confirmed.

import { useAction } from '../parts/action.ts';
import { SwitchRow } from '../parts/SwitchRow.tsx';
import { t } from '../i18n/index.ts';
import type { MailChannel, MailSwitches } from '../server/index.ts';
import { settingsPlace } from '../words/settings-place.ts';
import { AssistantSwitch, Way } from './ChannelParts.tsx';
import { setMail } from './channels.ts';

export function MailPart({ mail, perDay }: { mail: MailChannel; perDay: number }) {
  const { busy, error, run } = useAction();
  const set = (to: MailSwitches) => void run(() => setMail(to));
  return (
    <Way
      testId="mail-channel"
      state={mail.on ? 'on' : 'off'}
      name={t('Mail')}
      hint={t('What the board sends you by mail passes through your mail provider. It sends only the results of routines you choose and what the assistant tells you if you allow it; nothing you write by mail reaches the board. Switch it off here.')}
      sent={mail.on ? mail.sentToday : null}
      perDay={perDay}
      error={error}
    >
      {mail.address ? (
        <>
          <SwitchRow label={t('Mail to {address}', { address: mail.address })} checked={mail.on} disabled={busy !== null} onChange={(on) => set({ on })} />
          {mail.on && <AssistantSwitch on={mail.assistant} busy={busy !== null} onChange={(assistant) => set({ assistant })} />}
        </>
      ) : (
        <p className="secret-meta">{t('Confirm an e-mail address first, in {place}; then mail can be switched on here.', { place: settingsPlace('address') })}</p>
      )}
    </Way>
  );
}
