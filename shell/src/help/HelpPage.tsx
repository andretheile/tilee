// The help: pages of its own at /help and at their German twins under /hilfe, for
// anyone, signed in or not. They start no board, show nothing of any account, and ask the
// hub for nothing but the sign-in options, which every page without a session may ask: from them they
// know what this server offers. /help is the short help (ShortHelp.tsx), and below it each part has a page
// with everything about it (Documentation.tsx).
// They are part of the page and not a site of an account (crates/tiles/src/sites), so that every server has the
// ones of its own version, in the reader's language and with what it offers. The texts are each
// language's own (i18n/help/), Markdown rendered as elements (Markdown.tsx), which has no links; the
// few a page needs stand after its texts. The page's labels in them come from the page's own catalog. The texts are the largest part
// of the page after the German catalog and nobody needs them elsewhere, so each language's text is
// a file of its own, loaded here for the page's language only (useHelpText). Until it is there the
// card stands with its heading and a line that it loads; if it does not come, the card says so and
// offers to try again, and the rest of the page is as it was.

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { chunk, type Chunk } from '../chunks.ts';
import { StandardLookUnlessBoard } from '../components/Backdrop.tsx';
import { PageFoot } from '../components/Foot.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { useChunk } from '../hooks.ts';
import type { HelpPartId } from '../i18n/help/parts.ts';
import type { HelpWriter } from '../i18n/help/writing.ts';
import { t, useLanguage, type Language } from '../i18n/index.ts';
import type { SigninOptions } from '../shared/index.ts';
import { askSigninOptions, knownAppName, knownSigninOptions } from '../signin-options.ts';
import { helpAddress } from './address.ts';
import { Documentation } from './Documentation.tsx';
import { helpFacts } from './facts.ts';
import { HelpSearch } from './HelpSearch.tsx';
import { ShortHelp } from './ShortHelp.tsx';

/** Each language's text, loaded on the first use and kept; a load that failed is asked for again (chunks.ts). */
const loadWriter: Record<Language, Chunk<HelpWriter>> = {
  en: chunk(() => import('../i18n/help/en.ts').then((module) => module.helpEn)),
  de: chunk(() => import('../i18n/help/de.ts').then((module) => module.helpDe)),
};

/** The help at `path`, which is one of its addresses. */
export function HelpPage({ path }: { path: string }) {
  const address = helpAddress(path);
  return address && <Help {...address} />;
}

function Help({ base, part }: { base: string; part: HelpPartId | null }) {
  const language = useLanguage();
  const { options, facts, text, failed, retry } = useHelpText(language);
  // The product's name as the sign-in pages show it: APP_NAME from the same answer, else the default.
  const brand = knownAppName();
  const title = part && text ? text.parts[part].title : null;
  useEffect(() => {
    document.title = (part ? [title, t('Documentation'), brand] : [t('Help'), brand]).filter(Boolean).join(' · ');
  }, [part, title, brand, language]);
  const { top, toTop } = usePlaces(text !== null, part);

  const shown = {
    text,
    facts,
    base,
    brand,
    search: text && <HelpSearch text={text} base={base} part={part} onTop={toTop} />,
    waiting: !text && <Waiting failed={failed} onRetry={retry} />,
  };
  return (
    <div className={part ? 'docs' : 'auth-page help-page'}>
      <StandardLookUnlessBoard />
      {part ? <Documentation {...shown} part={part} top={top} onTop={toTop} /> : <ShortHelp {...shown} />}
      <PageFoot language options={options} />
    </div>
  );
}

/** What this server offers and the help's text about it. The text is null until both are there. */
function useHelpText(language: Language) {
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
  const facts = useMemo(() => helpFacts(options ?? null), [options]);
  const text = useMemo(() => (options !== undefined && writer ? writer(facts) : null), [options, writer, facts]);
  return { options: options ?? null, facts, text, failed, retry };
}

/**
 * Goes to the place the address names, a heading with that id: a part's in the short help, a section's on a
 * part's page. Within a page the browser goes there by itself, as often as a link is pressed. Here is
 * what it cannot do: go there once the text has come, or when another page of the help is shown. The
 * heading has the focus then too, so that Tab goes on inside it. On Back from another page the browser
 * puts the page where the reader left it, after this.
 * A part's page reached from another page of the help without such a place has the focus on its own
 * heading (`top`); one opened directly begins where every page does.
 */
function usePlaces(loaded: boolean, part: HelpPartId | null): { top: RefObject<HTMLHeadingElement | null>; toTop: () => void } {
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
  return { top, toTop };
}

/** In the text's place until it is there, or when it did not come. */
function Waiting({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  if (!failed) return <LoadingRows />;
  return (
    <p className="help-loading" role="alert">
      {t('The help could not be loaded. Check your connection, or reload the page.')}{' '}
      <button type="button" className="link-button" onClick={onRetry} data-testid="help-retry">
        {t('Try again')}
      </button>
    </p>
  );
}
