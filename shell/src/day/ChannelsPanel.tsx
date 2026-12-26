// Settings, "Notifications": the ways to reach the person besides the board. The server may have a Telegram bot and mail;
// each account switches them on for itself. Before anything is switched on, the page says what passes through that
// service, what the board sends there, and how to switch it off.

import { useEffect } from 'react';
import { LoadingRows } from '../components/Skeleton.tsx';
import { t } from '../i18n/index.ts';
import { useKept } from '../server/index.ts';
import { channels } from './channels.ts';
import { DevicePart } from './DevicePart.tsx';
import { MailPart } from './MailPart.tsx';
import { useSurroundings } from './surroundings.ts';
import { TelegramPart } from './TelegramPart.tsx';

export function ChannelsPanel() {
  const { account } = useSurroundings();
  const { value } = useKept(channels);
  useEffect(() => void channels.load(), []);
  if (!value) return <LoadingRows />;
  const { telegram, mail, device, perDay } = value;
  return (
    <div className="settings-body channels-settings" data-testid="channels-settings">
      {!telegram && !mail && !device && <p className="field-hint">{t('This server has no way to reach you outside the board yet: its administrator can set up a Telegram bot or mail.')}</p>}
      {telegram && <TelegramPart telegram={telegram} perDay={perDay} />}
      {mail && <MailPart mail={mail} perDay={perDay} />}
      {device && <DevicePart device={device} perDay={perDay} account={account ?? ''} />}
    </div>
  );
}
