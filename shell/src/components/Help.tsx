// The help: pages of its own at /help and at their German twins under /hilfe, for
// anyone, signed in or not. They start no board, show nothing of any account, and ask the
// hub for nothing but the sign-in options, which every page without a session may ask: from them they
// know what this server offers. /help is the short help: every part in a few lines, in groups, each
// with its address there (/help#agent) and a link to its own page (/help/agent), which holds
// everything about it under headings with addresses of their own (/help/agent#mail). These pages are the
// full documentation, laid out as a website of its own: a bar with the search (HelpSearch.tsx), and
// beside the text the list of all parts and the page's headings, folded over it on a narrower screen.
// They are part of the page and not a site of an account (crates/tiles/src/sites), so that every server has the
// ones of its own version, in the reader's language and with what it offers. The texts are each
// language's own (i18n/help/), Markdown rendered as elements (Markdown.tsx), which has no links; the
// few a page needs stand after its texts. The page's labels in them come from the page's own catalog. The texts are the largest part
// of the page after the German catalog and nobody needs them elsewhere, so each language's text is
// a file of its own, loaded here for the page's language only (useHelpWriter). Until it is there the
// card stands with its heading and a line that it loads; if it does not come, the card says so and
// offers to try again, and the rest of the page is as it was.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SOURCE_REPOSITORY_URL, type SigninOptions } from '../shared/index.ts';
import { chunk, type Chunk } from '../chunks.ts';
import { HELP_GROUPS, HELP_PARTS, helpFacts, sections, type HelpFacts, type HelpPartId, type HelpSection, type HelpText, type HelpWriter } from '../help.ts';
import { linkTo, useChunk, useMedia } from '../hooks.ts';
import { askSigninOptions, knownAppName, knownSigninOptions } from '../signin-options.ts';
import { t, tx, useLanguage, type Language } from '../i18n/index.ts';
import { StandardLookUnlessBoard } from './Backdrop.tsx';
import { PageFoot } from './Foot.tsx';
import { HelpClip } from './HelpClip.tsx';
import { HelpSearch } from './HelpSearch.tsx';
import { BackIcon, BoardMark } from './icons.tsx';
import { Markdown } from './Markdown.tsx';

/** Each language's text, loaded on the first use and kept; a load that failed is asked for again (chunks.ts). */
const loadWriter: Record<Language, Chunk<HelpWriter>> = {
  en: chunk(() => import('../i18n/help/en.ts').then((module) => module.helpEn)),
  de: chunk(() => import('../i18n/help/de.ts').then((module) => module.helpDe)),
};

/** Room for the list of all parts beside the text, and for the page's headings on its other side (styles.css has the same widths). */
const ROOM_FOR_TOPICS = '(min-width: 1024px)';
const ROOM_FOR_HEADINGS = '(min-width: 1280px)';

/** /help and /hilfe (`base`), and below them the page of one `part`. */
export function HelpPage({ base, part }: { base: string; part: HelpPartId | null }) {
  const language = useLanguage();
  // undefined while the answer is on its way; null when there is none (the page then says "if your server offers it").
  // Reached from another page of the hub, the page knows it already and asks nothing.
  const [options, setOptions] = useState<SigninOptions | null | undefined>(() => knownSigninOptions() ?? undefined);
  useEffect(() => {
    if (knownSigninOptions()) return;
    let active = true;
    askSigninOptions().then(
      (answer) => active && setOptions(answer),
      () => active && setOptions(null),
    );
    return () => {
      active = false;
    };
  }, []);
  // The text of another language is never shown for this one: the help names the page's own labels, which are in the page's language.
  const { part: writer, failed, retry } = useChunk(loadWriter[language]);
  // Loaded: the server's answer and the text are both there (browser tests wait for it).
  const loaded = options !== undefined && writer !== null;
  const facts = useMemo(() => helpFacts(options ?? null), [options]);
  const text = useMemo(() => (loaded ? (writer?.(facts) ?? null) : null), [loaded, writer, facts]);
  const parts = useMemo(() => (part && text ? sections(text.parts[part].body) : []), [part, text]);

  // The product's name as the sign-in pages show it: APP_NAME from the same answer, else the default.
  const brand = knownAppName();
  const title = part && text ? text.parts[part].title : null;
  useEffect(() => {
    document.title = (part ? [title, t('Documentation'), brand] : [t('Help'), brand]).filter(Boolean).join(' · ');
  }, [part, title, brand, language]);

  // The place the address names is a heading with that id: a part's in the short help, a section's on a
  // part's page. Within a page the browser goes there by itself, as often as a link is pressed. Here is
  // what it cannot do: go there once the text has come, or when another page of the help is shown. The
  // heading has the focus then too, so that Tab goes on inside it. On Back from another page the browser
  // puts the page where the reader left it, after this.
  // A part's page reached from another page of the help without such a place has the focus on its own
  // heading; one opened directly begins where every page does.
  const top = useRef<HTMLHeadingElement>(null);
  const toTop = useCallback(() => {
    // The page's own address, without the place it named; Back leads to that place.
    if (window.location.hash) window.history.pushState(null, '', window.location.pathname);
    window.scrollTo(0, 0);
    top.current?.focus({ preventScroll: true });
  }, []);
  const shown = useRef<HelpPartId | null | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    const moved = shown.current !== undefined && shown.current !== part;
    shown.current = part;
    const id = window.location.hash.slice(1);
    const place = id ? document.getElementById(id) : null;
    if (place) {
      place.scrollIntoView({ block: 'start' });
      place.focus({ preventScroll: true });
    } else if (moved && part) top.current?.focus({ preventScroll: true });
  }, [loaded, part]);

  const besideTopics = useMedia(ROOM_FOR_TOPICS);
  const besideHeadings = useMedia(ROOM_FOR_HEADINGS);
  const headed = parts.filter((section) => section.id !== null);
  const search = text && <HelpSearch text={text} base={base} part={part} onTop={toTop} />;
  const waiting = !loaded && (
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
  );
  const foot = <PageFoot language options={options ?? null} />;

  if (part) {
    const group = HELP_GROUPS.find(({ parts: ids }) => (ids as readonly HelpPartId[]).includes(part))!;
    // From a part back to the short help, at the part's place there.
    const back = `${base}#${part}`;
    return (
      <div className="docs">
        <StandardLookUnlessBoard />
        <header className="docs-bar">
          <a className="back-link" href={back} onClick={linkTo(back)}>
            <BackIcon size={14} />
            <span>{t('Help')}</span>
          </a>
          <p className="docs-name">
            <BoardMark size={18} />
            <span>{brand}</span>
            <span className="docs-what">{t('Documentation')}</span>
          </p>
          {search}
        </header>
        <div className="docs-body">
          {text && besideTopics && (
            <div className="docs-side">
              <TopicMenu text={text} base={base} part={part} onTop={toTop} />
            </div>
          )}
          <main className="docs-main" data-testid="help" data-loaded={loaded ? '' : undefined}>
            {/* A space holds the line's height until the text is there. */}
            <p className="help-app">{text?.groups[group.id] ?? '\u00a0'}</p>
            <h1 className="docs-title" ref={top} tabIndex={-1}>
              {title ?? t('Documentation')}
            </h1>
            {waiting}
            {text && (
              <>
                {/* Closed again on the next page. */}
                {!besideTopics && (
                  <details key={part} className="help-fold">
                    <summary>{t('All topics')}</summary>
                    <TopicMenu text={text} base={base} part={part} onTop={toTop} />
                  </details>
                )}
                {!besideHeadings && headed.length > 1 && (
                  <details key={`${part}-headings`} className="help-fold">
                    <summary>{t('On this page')}</summary>
                    <Headings sections={headed} />
                  </details>
                )}
                <Topic key={`${part}-text`} text={text} facts={facts} base={base} part={part} sections={parts} />
              </>
            )}
          </main>
          {besideHeadings && headed.length > 1 && (
            <div className="docs-side docs-side-end">
              <Headings sections={headed} titled />
            </div>
          )}
        </div>
        {foot}
      </div>
    );
  }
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
        {waiting}
        {search}
        {text && <Overview text={text} facts={facts} base={base} />}
      </main>
      {foot}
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
            <section key={id} className="help-part" aria-labelledby={id} data-part={id}>
              <h3 id={id} className="help-part-title" tabIndex={-1}>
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

/** The list of all that can leave a server for a monitoring program, as the source has it. */
const EVENTS_URL = `${SOURCE_REPOSITORY_URL}/blob/main/docs/events.md`;

/** How Tilee is built and why, in the source: for whoever works on it, where this help is for whoever uses it. */
const ARCHITECTURE_URL = `${SOURCE_REPOSITORY_URL}/blob/main/docs/architecture/README.md`;

/** The page of one part: everything about it, the parts that say more, and the ones before and after it. */
function Topic({ text, facts, base, part, sections: shown }: { text: HelpText; facts: HelpFacts; base: string; part: HelpPartId; sections: readonly HelpSection[] }) {
  const { see = [], clips = {} } = text.parts[part];
  const at = HELP_PARTS.indexOf(part);
  const step = (id: HelpPartId | undefined, label: string, className: string) =>
    id && (
      <a className={`help-step ${className}`} href={`${base}/${id}`} onClick={linkTo(`${base}/${id}`)}>
        <span className="help-step-label">{label}</span> <span className="help-step-title">{text.parts[id].title}</span>
      </a>
    );
  return (
    <div className="help-topic" data-topic={part}>
      {shown.map(({ id, title, body }) =>
        id ? (
          <section key={id} aria-labelledby={id}>
            <h2 id={id} className="help-heading" tabIndex={-1}>
              {title}
            </h2>
            <Markdown text={body} />
            {id === 'monitoring' && (
              <a className="auth-link" href={EVENTS_URL} target="_blank" rel="noopener noreferrer">
                {t('Everything such a program can learn')}
              </a>
            )}
            {clips[id] && <HelpClip clip={clips[id]} />}
          </section>
        ) : (
          <Markdown key="lead" text={body} />
        ),
      )}
      {part === 'more-help' && (
        <>
          <OperatorTexts imprint={facts.imprint === true} privacy={facts.privacy === true} />
          <p className="help-see">
            <a className="auth-link" href={ARCHITECTURE_URL} target="_blank" rel="noopener noreferrer" data-testid="help-architecture">
              {t('How Tilee is built, for developers')}
            </a>
          </p>
        </>
      )}
      {see.length > 0 && (
        <p className="help-see">
          {tx('See also: {parts}', {
            parts: see.map((other, index) => (
              <span key={other}>
                {index > 0 && ', '}
                <a className="auth-link" href={`${base}/${other}`} onClick={linkTo(`${base}/${other}`)}>
                  {text.parts[other].title}
                </a>
              </span>
            )),
          })}
        </p>
      )}
      <nav className="help-steps" aria-label={t('More topics')}>
        {step(HELP_PARTS[at - 1], t('Previous topic'), 'help-step-back')}
        {step(HELP_PARTS[at + 1], t('Next topic'), 'help-step-on')}
      </nav>
    </div>
  );
}

/** The headings of a part's page, each with its place there; `titled`: with their own name over them. */
function Headings({ sections: shown, titled = false }: { sections: readonly HelpSection[]; titled?: boolean }) {
  return (
    <nav className="help-headings" aria-label={t('On this page')} data-testid="help-headings">
      {titled && <p className="help-menu-title">{t('On this page')}</p>}
      <ul>
        {shown.map(({ id, title }) => (
          <li key={id}>
            <a className="help-menu-link" href={`#${id}`}>
              {title}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Every part by its heading, in the groups of the short help. `onTop`: goes to the top of the page shown now, for its own link. */
function TopicMenu({ text, base, part, onTop }: { text: HelpText; base: string; part: HelpPartId; onTop: () => void }) {
  const go = (id: HelpPartId) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    linkTo(`${base}/${id}`)(event);
    // The link did not leave the click to the browser (a new tab), and the page is this one already.
    if (id === part && event.defaultPrevented) onTop();
  };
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
                <a className="help-menu-link" href={`${base}/${id}`} onClick={go(id)} aria-current={id === part ? 'page' : undefined}>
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
