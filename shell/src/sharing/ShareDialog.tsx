// Who sees one of the owner's widgets: people named one by one, some of the owner's
// lists, everyone on this server, and one public link; and who of them may change what is in it,
// per person, per list and for everyone on this server. The page and the public link only ever
// show it. The first thing is a person, by name or handle; the page and copies for others stand
// in a fold at the end. Every change applies at once and is logged by the hub. Only the owner can get
// here: sharing needs a session, never the workspace token.

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { CloseButton } from '../components/CloseButton.tsx';
import { WithHint } from '../components/Hint.tsx';
import { t } from '../i18n/index.ts';
import { useKept, type PageAuthor, type SiteInfo } from '../server/index.ts';
import type { ThemeTokens } from '../shared/index.ts';
import { useWindow } from '../windows.ts';
import { AnyoneWithTheLink } from './AnyoneWithTheLink.tsx';
import { OnYourPage, pageSettings } from './OnYourPage.tsx';
import { PeopleSwitch } from './PeopleStep.tsx';
import { useChoice, useSteps } from './share-steps.ts';
import { audienceIn, lists, shares } from './shares.ts';
import { ShareWithLists } from './ShareWithLists.tsx';
import { ShareWithPeople } from './ShareWithPeople.tsx';
import { useSurroundings } from './surroundings.ts';

export type AwakeHint = 'roughly' | 'plainly';

interface ShareDialogProps {
  name: string;
  title: string;
  tokens: ThemeTokens;
  /** Copies for others, where the tile can have them, and whether the dialog opens there. Null leaves the part out. */
  copies: { at: boolean } | null;
  onClose: () => void;
  /** Opens the settings at "Page", for a page that is off. */
  onPageSettings?: () => void;
  /** Whether this instance has pages (PAGES); without them, "On my page" is not offered. */
  pages: boolean;
  /** A site: shown to others on the page only, at an address of its own. */
  site?: SiteInfo;
  /**
   * The published widget is made to know its people, and whose page it is by the
   * hub's record; the same view as the switch's, in the draft too.
   */
  peopleOffer?: { author?: PageAuthor };
  /**
   * The widget has a query and the workspace sleeps on this server, so
   * whoever sees it can roughly tell from its answers when the workspace was last awake (`roughly`); or,
   * with a query that takes parameters, which no stored answer hides, when it is awake (`plainly`).
   */
  tellsAwake: AwakeHint | null;
}

export function ShareDialog({ name, title, tokens, copies, onClose, onPageSettings, pages, site, peopleOffer, tellsAwake }: ShareDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const personField = useRef<HTMLInputElement>(null);
  useOpening(ref, personField, copies?.at === true);
  useEffect(() => {
    void lists.load();
    if (pages) void pageSettings.load();
  }, [pages]);
  const steps = useSteps(name);
  const [choice, change] = useChoice(name, steps);
  const audience = audienceIn(useKept(shares).value, name);
  const persons = audience.persons ?? [];
  const owned = useKept(lists).value?.owned ?? null;
  // Everybody whom the tile would know by name.
  const named = new Set([...persons, ...(owned ?? []).filter((list) => choice.lists.some((one) => one.id === list.id)).flatMap((list) => list.members)].map((person) => person.handle));
  const close = () => ref.current?.close();
  const onYourPage = pages && (
    <OnYourPage
      on={choice.page}
      steps={steps}
      onChange={(page) => change('page', { page })}
      address={site?.public ?? null}
      onSettings={
        onPageSettings &&
        (() => {
          close();
          onPageSettings();
        })
      }
    />
  );
  return (
    <dialog
      ref={ref}
      className={copies ? 'dialog share-dialog share-dialog-copies' : 'dialog share-dialog'}
      aria-labelledby="share-title"
      onClose={() => {
        focusBack(name);
        onClose();
      }}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === ref.current) close();
      }}
    >
      <div className="dialog-body">
        <Heading title={title} site={site !== undefined} onClose={close} />
        {steps.finished === false && (
          <p className="dialog-notice" role="status">
            {t('The builder is still working on this tile. You can share it when it is finished.')}
          </p>
        )}
        {tellsAwake && (
          <p className="share-hint" data-testid="share-awake-hint" data-awake={tellsAwake}>
            {tellsAwake === 'plainly'
              ? t('This tile asks your database with values that people who see it can choose, so they can tell when your AI is awake.')
              : t('This tile asks your database, so people who see it can roughly tell when your AI was last awake.')}
          </p>
        )}

        {site ? (
          onYourPage || (
            <p className="dialog-notice" role="status">
              {t('This server has no pages, so a site cannot be shown to others here.')}
            </p>
          )
        ) : (
          <>
            <ShareWithPeople tile={name} persons={persons} steps={steps} field={personField} />
            <ShareWithLists lists={owned} choice={choice} editors={persons.some((person) => person.access === 'edit')} steps={steps} onChange={change} onLeave={close} />
            {/* The switch, offered only for a tile made to know its people. */}
            {peopleOffer && (
              <PeopleSwitch
                people={named.size}
                listed={persons.length > 0 || choice.lists.length > 0}
                author={peopleOffer.author}
                everyone={choice.instance !== false}
                on={choice.people}
                disabled={steps.still}
                onChange={(people) => change('people', { people })}
              />
            )}
            <AnyoneWithTheLink tile={name} link={audience.public} steps={steps} />
            {(pages || copies) && <More name={name} title={title} tokens={tokens} page={onYourPage} onPage={choice.page} copies={copies && { ...copies, ready: steps.finished !== false }} />}
          </>
        )}

        {steps.error && (
          <p className="form-error" role="alert">
            {steps.error}
          </p>
        )}
      </div>
    </dialog>
  );
}

function Heading({ title, site, onClose }: { title: string; site: boolean; onClose: () => void }) {
  return (
    <header className="dialog-head">
      <div>
        <WithHint
          about={t('Share “{title}”', { title })}
          hint={
            <p>
              {site
                ? t('A site is shown to others only on your page. While it is there, it has an address of its own that anyone can open and pass on, as the builder last finished it.')
                : t('They see this tile live, and nothing else of your board. If you let them edit, they can change what is in it, not how it works.')}
            </p>
          }
        >
          <h2 id="share-title">{t('Share “{title}”', { title })}</h2>
        </WithHint>
      </div>
      <CloseButton onClick={onClose} />
    </header>
  );
}

/** Opens the window: with the focus in the field for a person, or at the copies for others where they were asked for. */
function useOpening(ref: RefObject<HTMLDialogElement | null>, personField: RefObject<HTMLInputElement | null>, atCopies: boolean): void {
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      // The field is the first thing to use. On a phone the keyboard would cover the dialog before it was read.
      if (!atCopies && window.matchMedia('(pointer: fine)').matches) personField.current?.focus();
    }
    if (atCopies) {
      const heading = dialog?.querySelector<HTMLElement>('#share-copies');
      heading?.scrollIntoView({ block: 'start' });
      heading?.focus({ preventScroll: true });
    }
  }, [ref, personField, atCopies]);
  useWindow(ref);
}

/**
 * The browser gives the focus back to what opened the window, the tile's menu button. Where
 * that is gone meanwhile, the focus goes to the tile's menu button, or into the opened tile's
 * sheet it was opened from.
 */
function focusBack(name: string): void {
  if (document.activeElement && document.activeElement !== document.body) return;
  const button = `.tile[data-widget="${CSS.escape(name)}"] .tile-menu-button`;
  const sheet = document.querySelector<HTMLElement>('dialog.tile-sheet[open]');
  const back = sheet ? (sheet.querySelector<HTMLElement>(button) ?? sheet) : document.querySelector<HTMLElement>(button);
  back?.focus();
}

interface MoreProps {
  name: string;
  title: string;
  tokens: ThemeTokens;
  /** The part about the person's page; none on a server without pages. */
  page: ReactNode;
  onPage: boolean;
  /** `ready`: the builder finished the tile, as far as is known. */
  copies: { at: boolean; ready: boolean } | null;
}

/** The other ways to show the tile, folded: open where the dialog was asked for at the copies. What is in it is made when it first opens, and stays. */
function More({ name, title, tokens, page, onPage, copies }: MoreProps) {
  const { Copies } = useSurroundings();
  const [more, setMore] = useState({ open: copies?.at === true, seen: copies?.at === true });
  return (
    <details
      className="share-more fold-plain"
      open={more.open}
      onToggle={(event) => {
        const { open } = event.currentTarget;
        setMore((before) => (before.open === open ? before : { open, seen: before.seen || open }));
      }}
    >
      <summary>
        <span>{page && copies ? t('Your page, copies for others') : page ? t('Your page') : t('Copies for others')}</span>
        {/* Said while it is closed too: the tile may be on the page already. */}
        {page && onPage && <span className="share-more-meta">{t('It is on your page.')}</span>}
      </summary>
      {more.seen && (
        <div className="share-more-body">
          {page}
          {copies?.ready && <Copies name={name} title={title} tokens={tokens} />}
        </div>
      )}
    </details>
  );
}
