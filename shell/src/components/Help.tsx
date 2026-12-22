// The help: a page of its own at /help and at its German twin /hilfe, for
// anyone, signed in or not. It starts no board, shows nothing of any account, and asks the
// hub for nothing but the sign-in options, which every page without a session may ask: from them it
// knows what this server offers. The texts are each language's own (i18n/help/), Markdown
// rendered as elements (Markdown.tsx); the page's labels in them come from the page's own catalog.
// It begins with the list of its parts; each part's id is its address. The texts are the largest part
// of the page after the German catalog and nobody needs them elsewhere, so each language's text is
// a file of its own, loaded here for the page's language only (useHelpWriter). Until it is there the
// card stands with its heading and a line that it loads; if it does not come, the card says so and
// offers to try again, and the rest of the page is as it was.

import { useEffect, useState } from 'react';
import type { SigninOptions } from '@tilee/hub/shared';
import { knownSigninOptions, type BoardClient } from '../client.ts';
import { chunk } from '../chunks.ts';
import { contents, HELP_PARTS, helpFacts, type HelpPartId, type HelpWriter } from '../help.ts';
import { linkTo } from '../hooks.ts';
import { t, tx, useLanguage, type Language } from '../i18n/index.ts';
import { StandardLookUnlessBoard } from './Backdrop.tsx';
import { PageFoot } from './Foot.tsx';
import { BackIcon, BoardMark } from './icons.tsx';
import { knownAppName } from './Mail.tsx';
import { Markdown } from './Markdown.tsx';

/** Each language's text, loaded on the first use and kept; a load that failed is asked for again (chunks.ts). */
const loadWriter: Record<Language, () => Promise<HelpWriter>> = {
  en: chunk(() => import('../i18n/help/en.ts').then((module) => module.helpEn)),
  de: chunk(() => import('../i18n/help/de.ts').then((module) => module.helpDe)),
};
const writers: Partial<Record<Language, HelpWriter>> = {};

/**
 * The help's text in `language`: null while it loads, and `failed` when it did not come (`retry`
 * asks again). A text that was loaded before is there at once. The text of another language is never
 * shown for this one: the help names the page's own labels, which are in the page's language.
 */
function useHelpWriter(language: Language): { writer: HelpWriter | null; failed: boolean; retry: () => void } {
  const [, update] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const writer = writers[language] ?? null;
  useEffect(() => {
    if (writers[language]) return;
    let active = true;
    setFailed(false);
    loadWriter[language]().then(
      (loaded) => {
        writers[language] = loaded;
        if (active) update((n) => n + 1);
      },
      () => active && setFailed(true),
    );
    return () => {
      active = false;
    };
  }, [language, attempt]);
  return { writer, failed: failed && !writer, retry: () => setAttempt((n) => n + 1) };
}

const isPart = (id: string): id is HelpPartId => (HELP_PARTS as readonly string[]).includes(id);

/** The heading of a part, which the address's part brings into view and gives the focus. */
const headingId = (id: HelpPartId) => `help-${id}`;

/** The list's address: not a part's, so that it never takes a part's place. */
const CONTENTS = 'contents';

/** /help and /hilfe. */
export function HelpPage({ client }: { client: BoardClient }) {
  const language = useLanguage();
  // undefined while the answer is on its way; null when there is none (the page then says "if your server offers it").
  // Reached from another page of the hub, the page knows it already and asks nothing.
  const [options, setOptions] = useState<SigninOptions | null | undefined>(() => knownSigninOptions() ?? undefined);
  useEffect(() => {
    if (knownSigninOptions()) return;
    let active = true;
    client.signinOptions().then(
      (answer) => active && setOptions(answer),
      () => active && setOptions(null),
    );
    return () => {
      active = false;
    };
  }, [client]);
  const { writer, failed, retry } = useHelpWriter(language);
  // Loaded: the server's answer and the text are both there (browser tests wait for it).
  const loaded = options !== undefined && writer !== null;
  const facts = helpFacts(options ?? null);
  const text = writer?.(facts) ?? null;

  // The product's name as the sign-in pages show it: APP_NAME from the same answer, else the default.
  const brand = knownAppName();
  useEffect(() => {
    document.title = `${t('Help')} · ${brand}`;
  }, [brand, language]);

  // The part the address names, once the parts are there and whenever the address changes:
  // in view, with the focus on its heading, so that Tab goes on inside it.
  useEffect(() => {
    if (!loaded) return;
    const show = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      if (!isPart(id) && id !== CONTENTS) return;
      const heading = document.getElementById(isPart(id) ? headingId(id) : `${CONTENTS}-title`);
      if (!heading) return;
      heading.scrollIntoView({ block: 'start' });
      heading.focus({ preventScroll: true });
    };
    show();
    window.addEventListener('hashchange', show);
    return () => window.removeEventListener('hashchange', show);
  }, [loaded]);

  const titles = text ? (Object.fromEntries(contents(text).map((part) => [part.id, part.title])) as Record<HelpPartId, string>) : null;
  return (
    <div className="auth-page help-page">
      <StandardLookUnlessBoard />
      <main className="help-card" data-testid="help" data-loaded={loaded ? '' : undefined}>
        {/* The way back at the top, as the gallery has it: to the board, or to signing in. */}
        <a className="back-link help-back-link" href="/" onClick={linkTo('/')}>
          <BackIcon size={14} />
          <span>{t('Back')}</span>
        </a>
        <header className="help-head">
          <span className="auth-mark" aria-hidden="true">
            <BoardMark size={22} />
          </span>
          <p className="help-app">{brand}</p>
          <h1 className="auth-title">{t('Help')}</h1>
          {/* A space holds the line's height until the text is there, so that the card does not jump. */}
          <p className="auth-lead">{text?.lead ?? '\u00a0'}</p>
        </header>
        {!loaded && (
          <p className="help-loading" role={failed ? 'alert' : 'status'}>
            {failed ? t('The help could not be loaded. Check your connection, or reload the page.') : t('Loading…')}
            {failed && (
              <>
                {' '}
                <button type="button" className="link-button" onClick={retry} data-testid="help-retry">
                  {t('Try again')}
                </button>
              </>
            )}
          </p>
        )}
        {loaded && text && titles && (
          <>
            <nav id={CONTENTS} className="help-contents" aria-labelledby={`${CONTENTS}-title`} data-testid="help-contents">
              <h2 id={`${CONTENTS}-title`} className="help-contents-title" tabIndex={-1}>
                {t('Contents')}
              </h2>
              <ol>
                {contents(text).map((part) => (
                  <li key={part.id}>
                    <a className="auth-link" href={`#${part.id}`}>
                      {part.title}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
            {HELP_PARTS.map((id) => {
              const part = text.parts[id];
              return (
                <section key={id} id={id} className="help-part" aria-labelledby={headingId(id)} data-part={id}>
                  <h2 id={headingId(id)} className="help-part-title" tabIndex={-1}>
                    {part.title}
                  </h2>
                  <Markdown text={part.body} />
                  {id === 'more-help' && <OperatorTexts imprint={facts.imprint === true} privacy={facts.privacy === true} />}
                  {part.see && part.see.length > 0 && (
                    <p className="help-see">
                      {tx('See also: {parts}', {
                        parts: part.see.map((other, index) => (
                          <span key={other}>
                            {index > 0 && ', '}
                            <a className="auth-link" href={`#${other}`}>
                              {titles[other]}
                            </a>
                          </span>
                        )),
                      })}
                    </p>
                  )}
                  <p className="help-back">
                    <a className="auth-link" href={`#${CONTENTS}`}>
                      {t('To the contents')}
                    </a>
                  </p>
                </section>
              );
            })}
          </>
        )}
      </main>
      <PageFoot language options={options ?? null} />
    </div>
  );
}

/**
 * Where help ends: the operator's own texts, where the server has them, by the names the
 * page's foot gives them; the imprint first, since it says who runs the server.
 */
function OperatorTexts({ imprint, privacy }: { imprint: boolean; privacy: boolean }) {
  const texts = [imprint && { id: 'imprint', href: '/imprint', label: t('Imprint') }, privacy && { id: 'privacy', href: '/privacy', label: t('Privacy') }].filter(
    (text) => text !== false,
  );
  if (texts.length === 0) return null;
  return (
    <ul className="help-operator">
      {texts.map((text) => (
        <li key={text.id}>
          <a className="auth-link" href={text.href} onClick={linkTo(text.href)} data-testid={`help-${text.id}`}>
            {text.label}
          </a>
        </li>
      ))}
    </ul>
  );
}
