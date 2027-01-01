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
      hint={t('Mail passes through your mail provider. It contains routines you choose and hints you allow. Replies don’t arrive.')}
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
        <p className="secret-meta">{t('Confirm your e-mail address in {place} first.', { place: settingsPlace('address') })}</p>
      )}
    </Way>
  );
}
