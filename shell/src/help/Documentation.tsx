// The page of one part of the help, at /help/agent: everything about it under headings with addresses of their own
// (/help/agent#mail). These pages are the full documentation, laid out as a website of its own: a bar with the search, and
// beside the text the list of all parts and the page's headings, folded over it on a narrower screen.

import type { ReactNode, RefObject } from 'react';
import { BackIcon, BoardMark } from '../components/icons.tsx';
import { Markdown } from '../components/Markdown.tsx';
import { linkTo, useMedia } from '../hooks.ts';
import { HELP_GROUPS, HELP_PARTS, type HelpPartId } from '../i18n/help/parts.ts';
import type { HelpFacts, HelpText } from '../i18n/help/writing.ts';
import { t, tx } from '../i18n/index.ts';
import { SOURCE_REPOSITORY_URL } from '../shared/index.ts';
import { HelpClip } from './HelpClip.tsx';
import { OperatorTexts } from './OperatorTexts.tsx';
import { sections, type HelpSection } from './search.ts';

/** Room for the list of all parts beside the text, and for the page's headings on its other side (help.css has the same widths). */
const ROOM_FOR_TOPICS = '(min-width: 1024px)';
const ROOM_FOR_HEADINGS = '(min-width: 1280px)';

interface Shown {
  /** Null until it is there; `waiting` stands in its place. */
  text: HelpText | null;
  facts: HelpFacts;
  base: string;
  part: HelpPartId;
  brand: string;
  search: ReactNode;
  waiting: ReactNode;
  /** The page's own heading, which `onTop` goes to. */
  top: RefObject<HTMLHeadingElement | null>;
  onTop: () => void;
}

export function Documentation({ text, facts, base, part, brand, search, waiting, top, onTop }: Shown) {
  const besideTopics = useMedia(ROOM_FOR_TOPICS);
  const besideHeadings = useMedia(ROOM_FOR_HEADINGS);
  const group = HELP_GROUPS.find(({ parts }) => (parts as readonly HelpPartId[]).includes(part))!;
  const shown = text ? sections(text.parts[part].body) : [];
  const headed = shown.filter((section) => section.id !== null);
  // From a part back to the short help, at the part's place there.
  const back = `${base}#${part}`;
  return (
    <>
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
            <TopicMenu text={text} base={base} part={part} onTop={onTop} />
          </div>
        )}
        <main className="docs-main" data-testid="help" data-loaded={text ? '' : undefined}>
          {/* A space holds the line's height until the text is there. */}
          <p className="help-app">{text?.groups[group.id] ?? '\u00a0'}</p>
          <h1 className="docs-title" ref={top} tabIndex={-1}>
            {text?.parts[part].title ?? t('Documentation')}
          </h1>
          {waiting}
          {text && (
            <>
              {/* Closed again on the next page. */}
              {!besideTopics && (
                <details key={part} className="help-fold">
                  <summary>{t('All topics')}</summary>
                  <TopicMenu text={text} base={base} part={part} onTop={onTop} />
                </details>
              )}
              {!besideHeadings && headed.length > 1 && (
                <details key={`${part}-headings`} className="help-fold">
                  <summary>{t('On this page')}</summary>
                  <Headings sections={headed} />
                </details>
              )}
              <Topic key={`${part}-text`} text={text} facts={facts} base={base} part={part} sections={shown} />
            </>
          )}
        </main>
        {besideHeadings && headed.length > 1 && (
          <div className="docs-side docs-side-end">
            <Headings sections={headed} titled />
          </div>
        )}
      </div>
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
