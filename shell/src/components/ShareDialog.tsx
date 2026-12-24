// Who sees one of the owner's widgets: people named one by one, some of the owner's
// lists, everyone on this server, and one public link; and who of them may change what is in it,
// per person, per list and for everyone on this server. The page and the public link only ever
// show it. The first thing is a person, by name or handle; the page and copies for others stand
// under "More ways". Every change applies at once and is logged by the hub. Only the owner can get
// here: sharing needs a session, never the workspace token.

import { useCallback, useEffect, useRef, useState } from 'react';
import { hasOwnPage, type Audience, type BoardResponse, type PageAuthor, type ShareAccess, type ShareProposal, type SiteInfo, type ThemeTokens } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { linkTo } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { CheckIcon, CloseIcon, CopyIcon, GlobeIcon, LinkIcon, PageIcon, SpinnerIcon, UsersIcon } from './icons.tsx';
import { PeopleSwitch } from './People.tsx';
import { AccessSelect, knownPeople, PersonField, PersonRows } from './SharePerson.tsx';
import { FarConfirm, farPerson, FarRows, givenOf } from './OtherServers.tsx';
import { ShareCopies } from './ShareCopies.tsx';
import { peopleText } from './Sharing.tsx';
import { shownTitle } from '../tile-names.ts';

const NOBODY: Audience = { lists: [], instance: false, public: null, page: false };

/** What the user chose besides the people named one by one: the lists with their access, everyone on the server (or not), the page; and the switch that lets the tile know its people, when it changes. */
interface Choice {
  lists: { id: string; access: ShareAccess }[];
  instance: false | ShareAccess;
  page: boolean;
  people?: boolean;
}

/** What stands under "More ways", in its line. */
function joinWays(pages: boolean, copies: boolean): string {
  if (pages && copies) return t('Your page, copies for others');
  return pages ? t('Your page') : t('Copies for others');
}

function messageFor(error: unknown): string {
  if (error instanceof HubError && error.code === 'not_published') return t('Your agent has not committed this tile yet. Once it has, you can share it.');
  // The page's sentence for any other code, else the hub's message.
  return errorSentence(error);
}

/**
 * Server mode: the share action and the badge for the user's own tiles, and the dialog they open.
 * Local mode has no sharing, so tiles get neither. A notice or the person's own card in the gallery
 * asks for a tile's dialog at its copies for others (`shareAsked`): it opens there.
 */
export function useSharing(board: BoardResponse, state: ClientState, client: BoardClient, tokens: ThemeTokens, onPageSettings?: () => void) {
  const [open, setOpen] = useState<{ name: string; copies: boolean } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const onShare = useCallback((name: string) => setOpen({ name, copies: false }), []);
  const server = board.mode === 'server';
  const asked = state.shareAsked;
  useEffect(() => {
    if (!asked) return;
    client.takeShareAsk(asked.n);
    if (board.widgets[asked.widget]) setOpen({ name: asked.widget, copies: true });
  }, [asked, client, board.widgets]);
  const tileProps = (name: string) =>
    server && !name.startsWith('@') ? { audience: state.shares?.widgets[name], away: givenOf(state, name), onShare } : {};
  const pages = server && board.pages === true;
  const widget = open ? board.widgets[open.name] : undefined;
  // Copies for others are the builder's work: only of a tile with a page of its own, not without a workspace,
  // and not for a person whose builder an administrator switched off.
  const copies = hasOwnPage(widget?.manifest) && state.workspaceMode !== 'hub' && !state.noBuilder;
  const dialog =
    server && open !== null ? (
      <ShareDialog
        // Not the tile's name alone: the opened tile's sheet beside it is keyed by that name too.
        key={`share:${open.name}`}
        name={open.name}
        title={shownTitle(widget?.manifest) ?? open.name}
        state={state}
        client={client}
        tokens={tokens}
        copies={copies ? { proposals: board.galleryProposals === true, at: open.copies } : null}
        onClose={close}
        onPageSettings={onPageSettings}
        pages={pages}
        site={widget?.manifest.kind === 'site' ? (widget?.site ?? { name: '', public: null }) : undefined}
        peopleOffer={widget?.peopleOffer}
        tellsAwake={board.workspace?.sleep?.possible === true ? awakeHint(widget?.manifest.queries) : null}
      />
    ) : null;
  return { tileProps, dialog };
}

interface ShareDialogProps {
  name: string;
  title: string;
  state: ClientState;
  client: BoardClient;
  tokens: ThemeTokens;
  /**
   * Copies for others (ShareCopies.tsx), where the tile can have them: whether the gallery for
   * everyone is offered, and whether the dialog opens there. Null leaves the part out.
   */
  copies: { proposals: boolean; at: boolean } | null;
  onClose: () => void;
  /** Opens the settings at "Page", for a page that is off. */
  onPageSettings?: () => void;
  /** Whether this instance has pages (PAGES); without them, "On my page" is not offered. */
  pages?: boolean;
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
  tellsAwake?: AwakeHint | null;
}

type AwakeHint = 'roughly' | 'plainly';

/**
 * What a widget's queries let others tell, by its manifest as the board has it: a query
 * with parameters (`params` not empty) lets them ask what nobody asked before, which the workspace
 * answers at once while it is awake.
 */
function awakeHint(queries: Record<string, { params?: unknown[] }> | undefined): AwakeHint | null {
  const all = Object.values(queries ?? {});
  if (all.length === 0) return null;
  return all.some((query) => (query.params?.length ?? 0) > 0) ? 'plainly' : 'roughly';
}

function ShareDialog({ name, title, state, client, tokens, copies, onClose, onPageSettings, pages = false, site, peopleOffer, tellsAwake = null }: ShareDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const copiesAt = copies?.at === true;
  const [published, setPublished] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const error = failed ? messageFor(failed.error) : null;
  const [copied, setCopied] = useState(false);
  /** What the user just chose, shown until the hub has answered. */
  const [pending, setPending] = useState<Choice | null>(null);
  const audience = state.shares?.widgets[name] ?? NOBODY;
  const lists = state.lists?.owned ?? null;
  const chosen = pending?.lists ?? audience.lists.map((l) => ({ id: l.id, access: l.access }));
  const instance = pending?.instance ?? audience.instance;
  const onPage = pending?.page ?? audience.page;
  const accessOf = (id: string): ShareAccess | null => chosen.find((l) => l.id === id)?.access ?? null;
  const blocked = published === false;
  const pageSettings = state.pageSettings;
  const persons = audience.persons ?? [];
  const known = knownPeople(state);
  const personField = useRef<HTMLInputElement>(null);
  /** What was just done with a person, said to a screen reader and shown under the field. */
  const [told, setTold] = useState<string | null>(null);
  /** Somebody on another server is to have the tile, and the user has yet to confirm what is shown. */
  const [proposal, setProposal] = useState<ShareProposal | null>(null);
  const away = givenOf(state, name);
  /** "More ways": open when the dialog was asked for at the copies; what is in it is made when it first opens, and stays. */
  const [more, setMore] = useState({ open: copiesAt, seen: copiesAt });

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      // The field is the first thing to use. On a phone the keyboard would cover the dialog before it was read.
      if (!copiesAt && window.matchMedia('(pointer: fine)').matches) personField.current?.focus();
    }
    // Asked for at the copies for others: the dialog opens there.
    if (copiesAt) {
      const heading = dialog?.querySelector<HTMLElement>('#share-copies');
      heading?.scrollIntoView({ block: 'start' });
      heading?.focus({ preventScroll: true });
    }
    void client.loadLists();
    if (pages) void client.loadPageSettings();
    let active = true;
    client.isPublished(name).then(
      (yes) => active && setPublished(yes),
      () => active && setPublished(null),
    );
    return () => {
      active = false;
    };
  }, [client, name, pages, copiesAt]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setFailed(null);
    try {
      await action();
    } catch (failure) {
      setFailed({ error: failure });
      if (failure instanceof HubError && failure.code === 'not_published') setPublished(false);
    } finally {
      setBusy(null);
    }
  };

  const update = (key: string, next: Choice) => {
    setPending(next);
    void run(key, () => client.setAudience(name, next)).finally(() => setPending(null));
  };
  const sharePerson = async (handle: string, access: ShareAccess) => {
    setBusy('person');
    setFailed(null);
    setTold(null);
    try {
      const now = await client.sharePerson(name, handle, access);
      const person = now.persons?.find((p) => p.handle === handle);
      setTold(t('Shared with {name} (@{handle}).', { name: person?.name ?? handle, handle }));
    } catch (failure) {
      if (failure instanceof HubError && failure.code === 'not_published') setPublished(false);
      throw failure;
    } finally {
      setBusy(null);
    }
  };
  const proposeFar = async (address: string) => {
    setTold(null);
    try {
      setProposal(await client.proposeFar(name, address));
    } catch (failure) {
      if (failure instanceof HubError && failure.code === 'not_published') setPublished(false);
      throw failure;
    }
  };
  const backToField = (said: string | null) => {
    setProposal(null);
    setTold(said);
    window.setTimeout(() => personField.current?.focus({ preventScroll: true }));
  };
  const setPersonAccess = (handle: string, access: ShareAccess) => {
    setTold(null);
    void run('persons', () => client.sharePerson(name, handle, access));
  };
  const stopPerson = (handle: string) => {
    const person = persons.find((p) => p.handle === handle);
    setTold(null);
    void run('persons', async () => {
      await client.stopPerson(name, handle);
      setTold(t('No longer shared with {name} (@{handle}).', { name: person?.name ?? handle, handle }));
      // Their row went, with the button that was pressed.
      personField.current?.focus({ preventScroll: true });
    });
  };
  const setLists = (next: Choice['lists']) => update('lists', { lists: next, instance, page: onPage });
  const setInstance = (next: false | ShareAccess) => update('instance', { lists: chosen, instance: next, page: onPage });
  const setOnPage = (on: boolean) => update('page', { lists: chosen, instance, page: on });
  const anyEditors = persons.some((p) => p.access === 'edit') || chosen.some((l) => l.access === 'edit') || instance === 'edit';
  // The switch, offered only for a tile made to know its people.
  const madeForPeople = peopleOffer !== undefined && !site;
  const peopleOn = pending?.people ?? audience.people === true;
  const named = new Set([...persons.map((p) => p.handle), ...chosen.flatMap((choice) => lists?.find((l) => l.id === choice.id)?.members.map((m) => m.handle) ?? [])]);
  const setPeople = (on: boolean) => update('people', { lists: chosen, instance, page: onPage, people: on });

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // No clipboard access: select the address so it can be copied by hand.
      ref.current?.querySelector<HTMLInputElement>('.share-link input')?.select();
    }
  };

  const pagePart = pages && (
    <section className="share-section" aria-labelledby="share-page">
      <h3 id="share-page" className="share-heading">
        {t('Your page')}
      </h3>
      <ul className="share-options">
        <li>
          <label className="share-option">
            <input type="checkbox" checked={onPage} disabled={blocked || busy !== null} onChange={() => setOnPage(!onPage)} />
            <span className="share-option-icon" aria-hidden="true">
              <PageIcon size={14} />
            </span>
            <span className="share-option-text">
              <span className="share-option-name">{t('On my page')}</span>
              <span className="share-option-meta">
                {pageSettings?.enabled
                  ? t('Anyone who opens {address}, signed in or not. View only', { address: pageSettings.url.replace(/^https?:\/\//, '') })
                  : t('For everyone who opens your page, once it is on. View only')}
              </span>
            </span>
          </label>
        </li>
      </ul>
      {pageSettings && !pageSettings.enabled && (
        <p className="share-hint">
          {pageSettings.unavailable
            ? t('Your handle is a path of this board, so your account cannot have a page.')
            : `${t('Your page is off, so nobody sees it there yet.')} `}
          {!pageSettings.unavailable && onPageSettings && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                ref.current?.close();
                onPageSettings();
              }}
            >
              {t('Switch your page on')}
            </button>
          )}
        </p>
      )}
      {site?.public && onPage && (
        <p className="share-hint" data-testid="site-address">
          {t('Its address: {address}', { address: site.public })}
        </p>
      )}
      {busy === 'page' ? (
        <p className="share-status" role="status">
          <SpinnerIcon size={12} /> {t('Saving…')}
        </p>
      ) : null}
    </section>
  );

  return (
    <dialog
      ref={ref}
      className={copies ? 'dialog share-dialog share-dialog-copies' : 'dialog share-dialog'}
      aria-labelledby="share-title"
      onClose={() => {
        // The browser gives the focus back to what opened the window, the tile's menu button. Where
        // that is gone meanwhile, the focus goes to the tile's menu button, or into the opened tile's
        // sheet it was opened from.
        const lost = !document.activeElement || document.activeElement === document.body;
        if (lost) {
          const tile = `.tile[data-widget="${CSS.escape(name)}"]`;
          const sheet = document.querySelector<HTMLElement>('dialog.tile-sheet[open]');
          const back = sheet ? (sheet.querySelector<HTMLElement>(`${tile} .tile-menu-button`) ?? sheet) : document.querySelector<HTMLElement>(`${tile} .tile-menu-button`);
          back?.focus();
        }
        onClose();
      }}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <div>
            <h2 id="share-title">{t('Share “{title}”', { title })}</h2>
            <p className="dialog-lead">
              {site
                ? t('A site is shown to others only on your page. While it is there, it has an address of its own that anyone can open and pass on, as your agent last committed it.')
                : t(
                    'They see this tile live, and nothing else of your board. If you let them edit, they can change what is in it, not how it works.',
                  )}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label={t('Close')} onClick={() => ref.current?.close()}>
            <CloseIcon size={14} />
          </button>
        </header>

        {blocked && (
          <p className="dialog-notice" role="status">
            {t('Your agent has not committed this tile yet, so it cannot be shared. Ask it to commit, then come back.')}
          </p>
        )}

        {tellsAwake && (
          <p className="share-hint" data-testid="share-awake-hint" data-awake={tellsAwake}>
            {tellsAwake === 'plainly'
              ? t('This tile asks your workspace’s database with values that people who see it can choose, so they can tell when your workspace is awake.')
              : t('This tile asks your workspace’s database, so people who see it can roughly tell when your workspace was last awake.')}
          </p>
        )}

        {!site && (
        <section className="share-section" aria-labelledby="share-people">
          <h3 id="share-people" className="share-heading">
            {t('People')}
          </h3>
          {proposal ? (
            <FarConfirm
              key={proposal.code}
              proposal={proposal}
              client={client}
              onAgain={setProposal}
              onDone={(share) => backToField(t('Offered to {name}. They see it once they take it.', { name: farPerson(share) }))}
              onBack={() => backToField(null)}
            />
          ) : (
          <PersonField
            field={personField}
            known={known}
            suggest={known.filter((person) => !persons.some((p) => p.handle === person.handle))}
            serverName={state.server}
            disabled={blocked}
            action={t('Share')}
            onShare={sharePerson}
            onShareFar={state.otherServers ? proposeFar : undefined}
          />
          )}
          <p className="share-status share-told" role="status">
            {told && (
              <>
                <CheckIcon size={12} /> {told}
              </>
            )}
          </p>
          <PersonRows persons={persons} disabled={busy !== null} onAccess={setPersonAccess} onStop={stopPerson} />
          <FarRows shares={away} client={client} onStopped={(share) => backToField(t('No longer shared with {name}.', { name: farPerson(share) }))} />
        </section>
        )}

        {!site && (
        <section className="share-section" aria-labelledby="share-groups">
          <h3 id="share-groups" className="share-heading">
            {t('Several people at once')}
          </h3>
          {lists === null ? (
            <p className="share-hint">{t('Loading your lists…')}</p>
          ) : (
            <ul className="share-options">
              {lists.map((list) => {
                const access = accessOf(list.id);
                const on = access !== null;
                const count = list.members.length;
                return (
                  <li key={list.id} className="share-row" data-list={list.name}>
                    <label className="share-option">
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={blocked || busy !== null}
                        onChange={() => setLists(on ? chosen.filter((l) => l.id !== list.id) : [...chosen, { id: list.id, access: 'view' }])}
                      />
                      <span className="share-option-icon" aria-hidden="true">
                        <UsersIcon size={14} />
                      </span>
                      <span className="share-option-text">
                        <span className="share-option-name">{list.name}</span>
                        <span className="share-option-meta">{peopleText(count)}</span>
                      </span>
                    </label>
                    {on && (
                      <AccessSelect
                        value={access}
                        label={t('What {list} may do', { list: list.name })}
                        disabled={blocked || busy !== null}
                        onChange={(next) => setLists(chosen.map((l) => (l.id === list.id ? { id: l.id, access: next } : l)))}
                      />
                    )}
                  </li>
                );
              })}
              <li className="share-row">
                <label className="share-option">
                  <input
                    type="checkbox"
                    checked={instance !== false}
                    disabled={blocked || busy !== null}
                    onChange={() => setInstance(instance === false ? 'view' : false)}
                  />
                  <span className="share-option-icon" aria-hidden="true">
                    <GlobeIcon size={14} />
                  </span>
                  <span className="share-option-text">
                    <span className="share-option-name">{t('Everyone on this server')}</span>
                    <span className="share-option-meta">{t('Every person with an account here')}</span>
                  </span>
                </label>
                {instance !== false && (
                  <AccessSelect value={instance} label={t('What everyone on this server may do')} disabled={blocked || busy !== null} onChange={setInstance} />
                )}
              </li>
            </ul>
          )}
          {anyEditors && (
            <p className="share-hint" data-testid="share-edit-hint">
              {t(
                'Whoever may tick and add changes the data for everyone who sees it, and their name shows with their change. The tile is told that name too, so it can learn who its editors are. Your agent treats what they write as their text, never as instructions.',
              )}
            </p>
          )}
          {busy === 'lists' || busy === 'instance' ? (
            <p className="share-status" role="status">
              <SpinnerIcon size={12} /> {t('Saving…')}
            </p>
          ) : null}
        </section>
        )}

        {madeForPeople && (
          <PeopleSwitch
            people={named.size}
            listed={persons.length > 0 || chosen.length > 0}
            author={peopleOffer?.author}
            everyone={instance !== false}
            on={peopleOn}
            disabled={blocked || busy !== null}
            onChange={setPeople}
          />
        )}

        {site && pagePart}
        {site && !pages && (
          <p className="dialog-notice" role="status">
            {t('This server has no pages, so a site cannot be shown to others here.')}
          </p>
        )}

        {!site && (
        <section className="share-section" aria-labelledby="share-public">
          <h3 id="share-public" className="share-heading">
            {t('Anyone with the link')}
          </h3>
          {audience.public ? (
            <div className="share-link">
              <input
                className="input"
                readOnly
                value={audience.public.url}
                aria-label={t('Public link')}
                onFocus={(event) => event.currentTarget.select()}
              />
              <div className="share-link-actions">
                <button type="button" className="button" onClick={() => void copy(audience.public?.url ?? '')}>
                  {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                  {copied ? t('Copied') : t('Copy')}
                </button>
                <button
                  type="button"
                  className="button button-danger"
                  disabled={busy !== null}
                  onClick={() => void run('public', () => client.revokePublicLink(name))}
                >
                  {busy === 'public' && <SpinnerIcon size={13} />}
                  {t('Revoke')}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="button"
              disabled={blocked || busy !== null}
              onClick={() => void run('public', () => client.createPublicLink(name))}
            >
              {busy === 'public' ? <SpinnerIcon size={13} /> : <LinkIcon size={13} />}
              {t('Create public link')}
            </button>
          )}
          <p className="share-hint">
            {t(
              'Anyone with the link sees this tile without signing in, never changes it, and never sees who did. Search engines are asked to stay away. Revoking the link stops it at once.',
            )}
          </p>
        </section>
        )}

        {!site && (pages || copies) && (
          <details
            className="share-more"
            open={more.open}
            onToggle={(event) => {
              const { open } = event.currentTarget;
              setMore((before) => (before.open === open ? before : { open, seen: before.seen || open }));
            }}
          >
            <summary>
              <span>{t('More ways')}</span>
              {/* Said while it is closed too: the tile may be on the page already. */}
              <span className="share-more-meta">
                {pages && onPage ? t('It is on your page.') : joinWays(pages, copies !== null)}
              </span>
            </summary>
            {more.seen && (
              <div className="share-more-body">
                {pagePart}
                {copies && published !== false && <ShareCopies name={name} title={title} client={client} state={state} tokens={tokens} proposals={copies.proposals} />}
              </div>
            )}
          </details>
        )}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <footer className="dialog-foot">
          <a
            className="dialog-link"
            href="/lists"
            onClick={(event) => {
              linkTo('/lists')(event);
              if (event.defaultPrevented) ref.current?.close();
            }}
          >
            {t('Manage your lists')}
          </a>
          <button type="button" className="button button-primary" onClick={() => ref.current?.close()}>
            {t('Done')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
