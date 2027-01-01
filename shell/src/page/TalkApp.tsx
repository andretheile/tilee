// The plain chat's page (/chat) with its session: signed in or not, and the live stream. It asks for nothing of the board,
// so that a phone has it at once, and loads on its own (chunks.ts).

import { useEffect } from 'react';
import { account, followAccount, SignInPage } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { StandardBackdrop } from '../look/index.ts';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { useApplyTheme, useThemeTokens, WAITING_THEME } from '../parts/hooks.ts';
import { heardPageBuild } from '../parts/page-build.ts';
import { store } from '../parts/store.ts';
import { closeStream, errorSentence, hear, openStream, send, sendsBy, signedOut, streamOpen, useKept, whenSignedIn, whenSignedOut, type StreamHolder } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { TalkPage, talks } from '../talk/index.ts';
import { isSessionOver } from './session-over.ts';

const auth = store<'unknown' | 'signed-in' | 'signed-out'>('unknown');
let isRunning = false;

sendsBy(async <T,>(method: string, url: string, body?: unknown, again?: boolean) => {
  try {
    return await send<T>(method, url, body, again);
  } catch (error) {
    if (isSessionOver(error)) signedOut();
    throw error;
  }
});

const stream: StreamHolder = {
  at: '/api/talks/events',
  up: () => {},
  down: () => {},
  // The answer says whether the hub is away or the session over.
  stillWanted: async () => {
    await talks.load();
    return isRunning && auth.get() === 'signed-in';
  },
};

async function begin(): Promise<void> {
  if (!isRunning) return;
  await talks.load();
  if (!isRunning || talks.get().value === null) return;
  auth.set('signed-in');
  void account.need();
  if (!streamOpen()) openStream(stream);
}

function follow(): () => void {
  isRunning = true;
  void begin();
  return () => {
    isRunning = false;
    closeStream();
  };
}

whenSignedOut(() => auth.set('signed-out'));
whenSignedIn(() => {
  auth.set('unknown');
  return begin();
});
hear<{ id: string }>('build', ({ id }) => heardPageBuild(id));
followAccount();

export function TalkApp({ path }: { path: string }) {
  const session = auth.use();
  const { error } = useKept(talks);
  // Signed in, it is light or dark as the device is. The sign-in looks as it does everywhere.
  const tokens = useThemeTokens(session === 'signed-out' ? undefined : WAITING_THEME);
  useApplyTheme(tokens, true, true);
  useEffect(follow, []);
  if (session === 'signed-out') return <SignedOut tokens={tokens} />;
  if (session === 'signed-in') return <TalkPage path={path} />;
  return (
    <main className="public-status">
      {error === null ? (
        <LoadingRows />
      ) : (
        <>
          <p className="status-title">{t('Can’t reach the server')}</p>
          <p className="status-text">{errorSentence(error)}</p>
          <button type="button" className="button" onClick={() => void begin()}>
            {t('Try again')}
          </button>
        </>
      )}
    </main>
  );
}

function SignedOut({ tokens }: { tokens: ThemeTokens }) {
  return (
    <>
      <StandardBackdrop tokens={tokens} />
      <SignInPage lost={null} lead={t('to your chat')} />
    </>
  );
}
