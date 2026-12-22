// The help: pages of its own at /help and at their German twins under /hilfe, for
// anyone, signed in or not. They start no board, show nothing of any account, and ask the
// hub for nothing but the sign-in options, which every page without a session may ask: from them they
// know what this server offers. /help is the short help: every part in a few lines, in groups, each
// with its address there (/help#agent) and a link to its own page (/help/agent), which holds
// everything about it and, on a wide screen, the list of all parts beside it. The texts are each
// language's own (i18n/help/), Markdown rendered as elements (Markdown.tsx); the page's labels in
// them come from the page's own catalog. The texts are the largest part
// of the page after the German catalog and nobody needs them elsewhere, so each language's text is
// a file of its own, loaded here for the page's language only (useHelpWriter). Until it is there the
// card stands with its heading and a line that it loads; if it does not come, the card says so and
// offers to try again, and the rest of the page is as it was.

import { useEffect, useRef, useState } from 'react';
import type { SigninOptions } from '@tilee/hub/shared';
import { knownSigninOptions, type BoardClient } from '../client.ts';
import { chunk } from '../chunks.ts';
import { HELP_GROUPS, HELP_PARTS, helpFacts, isHelpPart, type HelpFacts, type HelpPartId, type HelpText, type HelpWriter } from '../help.ts';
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

/** The heading of a part in the short help, which the address's part brings into view and gives the focus. */
const headingId = (id: HelpPartId) => `help-${id}`;

/** /help and /hilfe (`base`), and below them the page of one `part`. */
export function HelpPage({ client, base, part }: { client: BoardClient; base: string; part: HelpPartId | null }) {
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
  const text = loaded ? (writer?.(facts) ?? null) : null;

  // The product's name as the sign-in pages show it: APP_NAME from the same answer, else the default.
  const brand = knownAppName();
  const title = part && text ? text.parts[part].title : null;
  useEffect(() => {
    document.title = [title, t('Help'), brand].filter(Boolean).join(' · ');
  }, [title, brand, language]);

  // In the short help, the part the address names, once the parts are there and whenever the address
  // changes: in view, with the focus on its heading, so that Tab goes on inside it. A part's page
  // reached from another page of the help has the focus on its heading too; one opened directly
  // begins where every page does.
  const top = useRef<HTMLHeadingElement>(null);
  const shown = useRef<HelpPartId | null | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    const moved = shown.current !== undefined && shown.current !== part;
    shown.current = part;
    if (part) {
      if (moved) top.current?.focus({ preventScroll: true });
      return;
    }
    const show = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      const heading = isHelpPart(id) ? document.getElementById(headingId(id)) : null;
      if (!heading) return;
      heading.scrollIntoView({ block: 'start' });
      heading.focus({ preventScroll: true });
    };
    show();
    window.addEventListener('hashchange', show);
    return () => window.removeEventListener('hashchange', show);
  }, [loaded, part]);

  // The way back at the top, as the gallery has it: from a part to the short help, at the part's place
  // there; from the short help to the board, or to signing in.
  const back = part ? { to: `${base}#${part}`, label: t('All topics') } : { to: '/', label: t('Back') };
  return (
    <div className={`auth-page help-page${part ? ' help-topic-page' : ''}`}>
      <StandardLookUnlessBoard />
      <div className="help-layout">
        {part && text && <TopicMenu text={text} base={base} part={part} />}
        <main className="help-card" data-testid="help" data-loaded={loaded ? '' : undefined}>
          <a className="back-link help-back-link" href={back.to} onClick={linkTo(back.to)}>
            <BackIcon size={14} />
            <span>{back.label}</span>
          </a>
          <header className="help-head">
            <span className="auth-mark" aria-hidden="true">
              <BoardMark size={22} />
            </span>
            <p className="help-app">{part ? `${brand} · ${t('Help')}` : brand}</p>
            <h1 className="auth-title" ref={top} tabIndex={-1}>
              {title ?? t('Help')}
            </h1>
            {/* A space holds the line's height until the text is there, so that the card does not jump. */}
            {!part && <p className="auth-lead">{text?.lead ?? '\u00a0'}</p>}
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
          {text && (part ? <Topic key={part} text={text} facts={facts} base={base} part={part} /> : <Overview text={text} facts={facts} base={base} />)}
        </main>
      </div>
      <PageFoot language options={options ?? null} />
    </div>
  );
}

/** The short help: the parts in their groups, each in a few lines with the way to its page. */
function Overview({ text, facts, base }: { text: HelpText; facts: HelpFacts; base: string }) {
  const groups = HELP_GROUPS.map((group) => (
    <section key={group.id} className="help-group" aria-labelledby={`help-group-${group.id}`} data-group={group.id}>
      <h2 id={`help-group-${group.id}`} className="help-group-title" tabIndex={-1}>
        {text.groups[group.id]}
      </h2>
      <div className="help-parts">
        {group.parts.map((id) => {
          const { title, short } = text.parts[id];
          const page = `${base}/${id}`;
          return (
            <section key={id} id={id} className="help-part" aria-labelledby={headingId(id)} data-part={id}>
              <h3 id={headingId(id)} className="help-part-title" tabIndex={-1}>
                {title}
              </h3>
              <Markdown text={short} />
              {id === 'more-help' && <OperatorTexts imprint={facts.imprint === true} privacy={facts.privacy === true} />}
              <a className="auth-link help-more" href={page} onClick={linkTo(page)} aria-label={t('Read more: {topic}', { topic: title })} data-testid="help-more">
                {t('Read more')}
              </a>
            </section>
          );
        })}
      </div>
    </section>
  ));
  return (
    <>
      {/* On a narrow screen, where the parts stand below one another (styles.css): the way to each group. */}
      <nav className="help-jump" aria-label={t('Contents')} data-testid="help-jump">
        {HELP_GROUPS.map((group) => (
          <a key={group.id} href={`#help-group-${group.id}`}>
            {text.groups[group.id]}
          </a>
        ))}
      </nav>
      {groups}
    </>
  );
}

/** The page of one part: everything about it, the parts that say more, and the next one. */
function Topic({ text, facts, base, part }: { text: HelpText; facts: HelpFacts; base: string; part: HelpPartId }) {
  const { body, see = [] } = text.parts[part];
  const next = HELP_PARTS[HELP_PARTS.indexOf(part) + 1];
  const link = (id: HelpPartId, label: string) => (
    <a className="auth-link" href={`${base}/${id}`} onClick={linkTo(`${base}/${id}`)}>
      {label}
    </a>
  );
  return (
    <div className="help-topic" data-topic={part}>
      <Markdown text={body} topHeading={2} />
      {part === 'more-help' && <OperatorTexts imprint={facts.imprint === true} privacy={facts.privacy === true} />}
      {(see.length > 0 || next) && (
        <footer className="help-topic-foot">
          {see.length > 0 && (
            <p className="help-see">
              {tx('See also: {parts}', {
                parts: see.map((other, index) => (
                  <span key={other}>
                    {index > 0 && ', '}
                    {link(other, text.parts[other].title)}
                  </span>
                )),
              })}
            </p>
          )}
          {next && <p className="help-next">{link(next, t('Next topic: {topic}', { topic: text.parts[next].title }))}</p>}
        </footer>
      )}
    </div>
  );
}

/** Every part by its heading, in the groups of the short help, beside a part's page where there is room (styles.css). */
function TopicMenu({ text, base, part }: { text: HelpText; base: string; part: HelpPartId }) {
  return (
    <nav className="help-menu" aria-label={t('All topics')} data-testid="help-menu">
      {HELP_GROUPS.map((group) => (
        <div key={group.id} className="help-menu-group">
          <p className="help-menu-title" id={`help-menu-${group.id}`}>
            {text.groups[group.id]}
          </p>
          <ul aria-labelledby={`help-menu-${group.id}`}>
            {group.parts.map((id) => (
              <li key={id}>
                <a className="help-menu-link" href={`${base}/${id}`} onClick={linkTo(`${base}/${id}`)} aria-current={id === part ? 'page' : undefined}>
                  {text.parts[id].title}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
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
