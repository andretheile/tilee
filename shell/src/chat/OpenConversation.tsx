// What stands under the open chat's head: the conversation, and the files that are attached to its next message, which
// stay while the person goes from one conversation to another. It is most of the chat's code, and a file of its own that
// loads soon after the page (chunks.ts; ChatPanel.tsx asks for it).

import { useEffect, useRef } from 'react';
import { useAttachments } from './attachments.ts';
import { ConversationView, type ConversationProps } from './ConversationView.tsx';

export function OpenConversation({ lateSince, ...props }: Omit<ConversationProps, 'attachments'>) {
  const attachments = useAttachments();
  // Only the first conversation came late: the next one is there as the person goes to it.
  const late = useRef(lateSince);
  useEffect(() => {
    late.current = null;
  }, []);
  return <ConversationView key={props.conversation} {...props} lateSince={late.current} attachments={attachments} />;
}
