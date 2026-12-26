// Attaching files to the message of one conversation: whether that is possible now, and what to say when it is not.

import { useEffect, useRef, useState } from 'react';
import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { useHeld } from '../parts/held.ts';
import { ask, type Conversation } from '../server/index.ts';
import { UPLOADS_PER_MESSAGE } from '../shared/index.ts';
import { unavailableText, type AttachedFile, type Attachments } from './attachments.ts';
import { given } from './input.ts';
import type { Standing } from './use-standing.ts';

export interface Attaching {
  files: readonly AttachedFile[];
  isFull: boolean;
  /** Why no file can be attached now, or null. */
  unavailable: string | null;
  /** Why the last files were not attached, or not all of them. */
  error: string | null;
  attach: (files: readonly File[]) => void;
  /** Says why no file can be attached. */
  refuse: () => void;
  remove: (keys: readonly string[]) => void;
}

export function useAttaching(conversation: Conversation, { of, attach, remove }: Attachments, { status, online }: Standing): Attaching {
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const noWorkspace = status === 'no-workspace';
  // Asked when the conversation shows, and again when the workspace comes or goes.
  useEffect(() => {
    let isCurrent = true;
    void ask('GET /api/chat/uploads').then(
      ({ available, reason }) => isCurrent && setUnavailable(available ? null : unavailableText(reason)),
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [online]);

  // Files that came with the ask to open this chat (a tile's menu, a drop on a tile): attached once it is known whether
  // files can be.
  const gave = useHeld(given);
  const taken = useRef<readonly File[] | null>(null);
  useEffect(() => {
    if (gave?.conversation !== conversation || taken.current === gave.files) return;
    const { files } = gave;
    taken.current = files;
    given.set(null);
    void ask('GET /api/chat/uploads').then(
      ({ available, reason }) => {
        const why = noWorkspace ? t('No AI yet') : available ? null : unavailableText(reason);
        setError(why ?? attach(conversation, files));
      },
      (failure: unknown) => setError(errorSentence(failure)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for the files given
  }, [gave]);

  const files = of(conversation);
  const why = noWorkspace ? t('No AI yet') : unavailable;
  return {
    files,
    isFull: files.length >= UPLOADS_PER_MESSAGE,
    unavailable,
    error,
    attach: (list) => {
      if (list.length > 0) setError(why ?? attach(conversation, list));
    },
    refuse: () => setError(unavailable),
    remove: (keys) => remove(conversation, keys),
  };
}
