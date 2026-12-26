// The operator's texts: the privacy notice at /privacy, the
// imprint at /imprint and /impressum, and the terms of use at /terms and /nutzungsbedingungen. Each
// as its file has it, in the operator's words and in one language, through the
// page's renderer for text that is not trusted (Markdown.tsx: React elements, never HTML; a link
// opens apart from the page). Anyone may read them, signed in or not; they start no board. Each says
// which server it belongs to and leads to its first page, and its foot links the other texts where
// there are any (Foot.tsx). One page for all of them: a further text is one more
// entry in WORDS.

import { useEffect, useState } from 'react';
import { linkTo } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { send } from '../request.ts';
import { AuthLayout } from '../entry/index.ts';
import { StandardLookUnlessBoard } from '../look/index.ts';
import type { OperatorText } from '../server/index.ts';
import type { OperatorTextName } from '../shared/index.ts';
import { useServerOptions } from '../parts/Foot.tsx';
import { Markdown } from './Markdown.tsx';

/** What the page says around each text, in the page's language when it is called. */
const WORDS: Record<OperatorTextName, () => { title: string; lead: (app: string, host: string) => string; none: string }> = {
  privacy: () => ({
    title: t('Privacy'),
    lead: (app, host) => t('The privacy notice of {app} at {host}.', { app, host }),
    none: t('This server has no privacy notice.'),
  }),
  imprint: () => ({
    title: t('Imprint'),
    lead: (app, host) => t('The imprint of {app} at {host}.', { app, host }),
    none: t('This server has no imprint.'),
  }),
  terms: () => ({
    title: t('Terms of use'),
    lead: (app, host) => t('The terms of use of {app} at {host}.', { app, host }),
    none: t('This server has no terms of use.'),
  }),
};

/** One of the texts: loaded once, and the page's sentence where the server has none. */
export function NoticePage({ notice }: { notice: OperatorTextName }) {
  const [text, setText] = useState<string | null | false>(null);
  useEffect(() => {
    let active = true;
    send<OperatorText>('GET', `/api/${notice}`).then(
      (found) => active && setText(found.text),
      () => active && setText(false),
    );
    return () => {
      active = false;
    };
  }, [notice]);
  const app = useServerOptions()?.appName ?? '';
  const host = window.location.host;
  const words = WORDS[notice]();
  return (
    <>
      <StandardLookUnlessBoard />
      <AuthLayout title={words.title} lead={app ? words.lead(app, host) : null} wide>
        {text === null ? null : text === false ? (
          <p className="auth-lead" data-testid="notice-none">
            {words.none}
          </p>
        ) : (
          <div data-testid="notice-text">
            <Markdown text={text} />
          </div>
        )}
        {app && (
          <div className="auth-links">
            <a className="auth-link" href="/" onClick={linkTo('/')} data-testid="notice-home">
              {t('Go to {app}', { app })}
            </a>
          </div>
        )}
      </AuthLayout>
    </>
  );
}
