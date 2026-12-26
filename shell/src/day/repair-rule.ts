// A rule of what must fit that the hub cannot check any more: from the settings (Fits.tsx) and from the bell.

import { navigate } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';
import { toChat } from '../parts/to-chat.ts';

/** What the person sends the assistant to have a rule repaired that cannot be checked any more; null without a workspace, where no assistant is. */
export function repairRule(onHub: boolean, rule: { id: string; say: string }): (() => void) | null {
  if (onHub) return null;
  return () => {
    toChat.askAssistant(t('My rule “{rule}” ({id}) can no longer be checked. Look at the tile as it is now and propose the rule again so that it can.', { rule: rule.say, id: rule.id }));
    navigate('/');
  };
}
