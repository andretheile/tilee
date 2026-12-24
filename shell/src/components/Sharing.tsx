// Server mode pages about sharing: "Shared with me", grouped by
// owner, one shared widget on its own, and the user's lists with the lists they are on and the log
// of their audience changes.

import { useAction } from '../action.ts';
import { BarOrnament } from './Ornament.tsx';
import { MarkNotice } from './People.tsx';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { isFarOwner, parseWidgetRef, PERSON_ADDRESS_MAX, type BoardResponse, type MemberOf, type OwnedList, type SharedWidget, type SharesResponse, type ThemeTokens } from '@tilee/hub/shared';
import { errorSentence, HubError, type BoardClient, type ClientState } from '../client.ts';
import { fullTime, linkTo, relativeTime, useNow, useSearch } from '../hooks.ts';
import { t, tx } from '../i18n/index.ts';
import { BackToBoard, EditNotice, firstSteps, ToTop, TopBar } from './Chrome.tsx';
import { usePageChat } from './Chat.tsx';
import { PageFoot } from './Foot.tsx';
import { ActingBanner } from './PageAccounts.tsx';
import { PlaceButton } from './Place.tsx';
import { BackIcon, CheckIcon, CloseIcon, PencilIcon, PlusIcon, SpinnerIcon, TrashIcon, UsersIcon } from './icons.tsx';
import { FarRecord, GiveBack, Offers } from './OtherServers.tsx';
import { NotesShared } from './OthersNotes.tsx';
import { initials } from './people.ts';
import { unknownSentence } from './SharePerson.tsx';
import { SharedTile } from './Tile.tsx';
import { TileSheet, useHeldSheet } from './TileSheet.tsx';
import { closeSheet, isFullSearch, openTile, setSheetFull } from '../sheet.ts';
import { saidText } from '../i18n/said.ts';
import { settingsPath } from '../settings-place.ts';
import { endedSentence, endedText, joinAnd, shownTitle } from '../tile-names.ts';

const LISTS_PER_USER = 20;

function messageFor(error: unknown): string {
  if (error instanceof HubError) {
    switch (error.code) {
      case 'unknown_user':
        return unknownSentence();
      case 'own_list':
        return t('You always see your own tiles; add other people.');
      case 'list_name_taken':
        return t('You already have a list with that name.');
    }
  }
  // The page's sentence for any other code, else the hub's message.
  return errorSentence(error);
}

/** Why the user sees a tile, from `via`: named by its owner (themself or on a list, never which), or as everyone here. */
function viaText(via: readonly string[]): string {
  if (via.includes('server')) return t('Shared with you from another server');
  return via.some((v) => v === 'person' || v === 'list') ? t('Shared with you') : t('Shared with everyone here');
}

/** The share between two servers that a tile came by, for giving it back. */
const taken = (state: ClientState, ref: string) => state.otherServers?.received.find((share) => share.state === 'accepted' && share.ref === ref);

/** "Nobody on it yet", "1 person", "3 people": who is on a list. */
export function peopleText(count: number): string {
  return count === 0 ? t('Nobody on it yet') : t('{n} person|{n} people', { n: count });
}

type Section = 'shared' | 'lists';

interface SubPageProps {
  board: BoardResponse;
  tokens: ThemeTokens;
  state: ClientState;
  client: BoardClient;
  current: Section;
  children: React.ReactNode;
  /** A tile opened over the page: its sheet, given the chat, which goes into it while it is open. */
  sheet?: ((chat: React.ReactNode) => React.ReactNode) | null;
  /** Whether that sheet is open: one whose changes wait stays in the page closed (useHeldSheet). */
  sheetOpen?: boolean;
}

function SubPage({ board, tokens, state, client, current, children, sheet = null, sheetOpen = sheet !== null }: SubPageProps) {
  const bar = useRef<HTMLElement>(null);
  const chat = usePageChat({ board, state, client, tokens });
  return (
    <div className="page page-sub" data-has-dock={chat.inBar ? undefined : ''} data-chat-open={chat.open ? '' : undefined}>
      <TopBar bar={bar} board={board} state={state} client={client} place={current} heading={<BackToBoard board={board} />} ornament={<BarOrnament board={board} tokens={tokens} />} chat={sheetOpen ? null : chat.bar} onFirstSteps={firstSteps(state, client)} />
      <ActingBanner state={state} client={client} />
      {state.editNotice && <EditNotice message={state.editNotice.message} tone={state.editNotice.tone} onDismiss={() => client.dismissEditNotice()} />}
      <MarkNotice notice={state.markNotice} client={client} settingsHref={settingsPath('people')} />
      <nav className="tabs" aria-label={t('Sharing')}>
        <a className="tab" href="/shared" aria-current={current === 'shared' ? 'page' : undefined} onClick={linkTo('/shared')}>
          {t('Shared with me')}
        </a>
        <a className="tab" href="/lists" aria-current={current === 'lists' ? 'page' : undefined} onClick={linkTo('/lists')}>
          {t('Your lists')}
        </a>
      </nav>
      <main className="sub-main">{children}</main>
      {/* The server's links. */}
      <PageFoot options={state.mailOptions} />
      <ToTop bar={bar} />
      {!sheetOpen && !chat.inBar && chat.dock}
      {!sheetOpen && chat.panel}
      {sheet?.(
        sheetOpen && (
          <>
            {chat.dock}
            {chat.panel}
          </>
        ),
      )}
    </div>
  );
}

// --- shared with me -----------------------------------------------------------------------

interface SharedProps {
  board: BoardResponse;
  tokens: ThemeTokens;
  state: ClientState;
  client: BoardClient;
}

/**
 * Shared with me: each tile as its cover, whose title opens it as a sheet over this page, at
 * /shared/<owner>/<name> (`sheet`).
 */
export function SharedView({ board, tokens, state, client, sheet: asked }: SharedProps & { sheet: { owner: string; name: string } | null }) {
  const title = t('Shared with me');
  const sheet = parseWidgetRef(useHeldSheet(asked && `@${asked.owner}/${asked.name}`, state.waitingTiles) ?? '');
  const sheetOpen = asked !== null;
  const opened = sheet ? state.shared?.widgets.find((w) => w.owner.handle === sheet.owner && w.name === sheet.name) : undefined;
  // Not shared any more, but on the person's board while it was: its last title.
  const ended = sheet && !opened ? board.ended?.[`@${sheet.owner}/${sheet.name}`] : undefined;
  useEffect(() => {
    document.title = (opened && sheetOpen ? [shownTitle(opened.manifest), `${opened.owner.name} (@${opened.owner.handle})`, board.appName] : [title, board.appName]).join(' · ');
  }, [title, opened, sheetOpen, board.appName]);
  const sheetTitleId = useId();
  const closeTile = useCallback(() => closeSheet('/shared'), []);
  const sheetFull = isFullSearch(useSearch());
  useEffect(() => {
    void client.loadShared();
  }, [client]);
  const widgets = state.shared?.widgets ?? null;
  const groups: { owner: SharedWidget['owner']; widgets: SharedWidget[] }[] = [];
  for (const widget of widgets ?? []) {
    const group = groups.find((g) => g.owner.handle === widget.owner.handle);
    if (group) group.widgets.push(widget);
    else groups.push({ owner: widget.owner, widgets: [widget] });
  }

  return (
    <SubPage
      board={board}
      tokens={tokens}
      state={state}
      client={client}
      current="shared"
      sheetOpen={sheetOpen}
      sheet={
        sheet &&
        ((chat) => (
          <TileSheet
            key={`sheet:${sheet.owner}/${sheet.name}`}
            name={`@${sheet.owner}/${sheet.name}`}
            open={sheetOpen}
            labelledBy={sheetTitleId}
            full={sheetFull}
            onLeaveFull={() => setSheetFull(false)}
            onClose={closeTile}
          >
            {opened ? (
              <SharedTile
                client={client}
                dataKey={opened.ref}
                name={opened.name}
                title={shownTitle(opened.manifest)}
                owner={opened.owner}
                server={opened.server}
                revision={opened.revision}
                url={opened.url}
                tokens={tokens}
                source={client}
                zone="full"
                onClose={closeTile}
                titleId={sheetTitleId}
                full={{ on: sheetFull, toggle: () => setSheetFull(!sheetFull) }}
                access={opened.access}
                viewer={board.user}
                write={opened.access === 'edit' ? (data, base, how) => client.putData(opened.ref, data, base, how) : undefined}
                changesWait={state.waitingTiles.includes(opened.ref)}
                people={opened.people}
                onPeopleAnswer={(answer) => client.answerPeople(opened.ref, answer)}
                myName={state.me?.name ?? null}
              />
            ) : (
              <div className="tile-sheet-missing">
                <h2 id={sheetTitleId} className="tile-title">
                  {ended ? endedSentence(ended) : t('Not shared with you')}
                </h2>
                <p>{state.shared ? (ended ? endedText(ended) : t('This tile is not shared with you, or there is none at this address.')) : (state.sharedError ?? t('Loading…'))}</p>
                <button type="button" className="button" onClick={closeTile}>
                  {t('Close')}
                </button>
              </div>
            )}
            {chat}
          </TileSheet>
        ))
      }
    >
      <div className="sub-intro">
        <h1 className="sub-title">{t('Shared with me')}</h1>
        <p className="sub-lead">
          {tx('Tiles other people share with you. They update live. To put one on your board, press {put}.', {
            put: <strong>{t('Put on my board')}</strong>,
          })}
        </p>
      </div>
      <Offers state={state} client={client} />
      {widgets === null ? (
        <p className="sub-empty">{state.sharedError ?? t('Loading…')}</p>
      ) : groups.length === 0 ? (
        <div className="empty">
          <p className="empty-title">{t('Nothing is shared with you yet')}</p>
          <p className="empty-text">{t('When someone shares a tile with you, or with everyone on this server, it shows up here.')}</p>
        </div>
      ) : (
        groups.map(({ owner, widgets: owned }) => (
          <section key={owner.handle} className="owner-group" aria-label={t('Shared by {name}', { name: owner.name })} data-owner={owner.handle}>
            <header className="owner-head">
              <span className="avatar" aria-hidden="true">
                {initials(owner.name)}
              </span>
              <div className="owner-names">
                <h2 className="owner-name">{owner.name}</h2>
                <p className={isFarOwner(owner.handle) ? 'owner-handle far-address' : 'owner-handle'}>@{owner.handle}</p>
              </div>
              <span className="owner-count">{t('{n} tile|{n} tiles', { n: owned.length })}</span>
            </header>
            <div className="shared-grid">
              {owned.map((widget) => {
                const style = { '--w': Math.min(widget.manifest.size.w, 12), '--h': widget.manifest.size.h } as React.CSSProperties;
                return (
                  <div key={widget.ref} className="shared-item" style={style}>
                    <SharedTile
                      client={client}
                      dataKey={widget.ref}
                      name={widget.name}
                      title={shownTitle(widget.manifest)}
                      owner={widget.owner}
                      server={widget.server}
                      revision={widget.revision}
                      url={widget.url}
                      tokens={tokens}
                      source={client}
                      zone="shared"
                      onOpen={() => openTile(widget.ref, 'shared')}
                      embed={widget.manifest.kind === 'embed' && widget.manifest.embed ? { url: widget.url, host: new URL(widget.url).host, allowed: true } : undefined}
                      place={<PlaceButton widgetRef={widget.ref} title={shownTitle(widget.manifest)} ownerName={widget.owner.name} size={widget.manifest.size} state={state} client={client} />}
                      access={widget.access}
                      viewer={board.user}
                      write={widget.access === 'edit' ? (data, base, how) => client.putData(widget.ref, data, base, how) : undefined}
                      changesWait={state.waitingTiles.includes(widget.ref)}
                      people={widget.people}
                      onPeopleAnswer={(answer) => client.answerPeople(widget.ref, answer)}
                      myName={state.me?.name ?? null}
                    />
                    <p className="shared-caption">
                      <span>{viaText(widget.via)}</span>
                      <code>{widget.ref}</code>
                    </p>
                    {taken(state, widget.ref) && <GiveBack share={taken(state, widget.ref)!} client={client} />}
                  </div>
                );
              })}
            </div>
          </section>
        ))
      )}
      {board.mode === 'server' && state.actor === null && <NotesShared client={client} state={state} />}
    </SubPage>
  );
}

// --- lists ----------------------------------------------------------------------------------

interface ListsProps {
  board: BoardResponse;
  tokens: ThemeTokens;
  state: ClientState;
  client: BoardClient;
}

export function ListsView({ board, tokens, state, client }: ListsProps) {
  const title = t('Your lists');
  useEffect(() => {
    document.title = [title, board.appName].join(' · ');
  }, [title, board.appName]);
  useEffect(() => {
    void client.loadLists();
    void client.loadShareLog();
  }, [client]);
  const lists = state.lists;

  return (
    <SubPage board={board} tokens={tokens} state={state} client={client} current="lists">
      <div className="sub-intro">
        <h1 className="sub-title">{t('Your lists')}</h1>
        <p className="sub-lead">{t('A list is a group of people, such as your family. Share a tile with a list and everyone on it sees it. Only you see what a list is called and who is on it.')}</p>
      </div>

      <CreateList client={client} full={(lists?.owned.length ?? 0) >= LISTS_PER_USER} />
      {lists === null ? (
        <p className="sub-empty">{t('Loading…')}</p>
      ) : lists.owned.length === 0 ? (
        <p className="sub-empty">{t('No lists yet.')}</p>
      ) : (
        <ul className="list-cards">
          {lists.owned.map((list) => (
            <ListCard key={list.id} list={list} board={board} shares={state.shares} client={client} />
          ))}
        </ul>
      )}

      <section className="sub-section" aria-labelledby="member-of">
        <h2 id="member-of" className="sub-heading">
          {t('Who shares with you by name')}
        </h2>
        <p className="sub-text">{t('People who share with you alone, or have you on a list of theirs. Only they see what a list is called. Leave, and you stop seeing what they share this way.')}</p>
        {lists && lists.memberOf.length === 0 && <p className="sub-empty">{t('Nobody shares with you by name yet.')}</p>}
        {lists && lists.memberOf.length > 0 && (
          <ul className="rows">
            {lists.memberOf.map((way) => (
              <MemberOfRow key={way.id ?? `@${way.owner.handle}`} way={way} me={state.me?.handle ?? board.user} client={client} />
            ))}
          </ul>
        )}
      </section>

      <ShareLog log={state.shareLog} board={board} />
      <FarRecord state={state} />
    </SubPage>
  );
}

function CreateList({ client, full }: { client: BoardClient; full: boolean }) {
  const [name, setName] = useState('');
  const { busy, error, run, clear } = useAction(messageFor);
  useEffect(() => clear(), [name, clear]);
  return (
    <form
      className="inline-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        void run(() => client.createList(name.trim()), 'create').then((ok) => ok && setName(''));
      }}
    >
      <input
        className="input"
        placeholder={full ? t('You have {n} lists, the most there can be', { n: LISTS_PER_USER }) : t('New list, such as Family')}
        aria-label={t('Name of a new list')}
        maxLength={40}
        value={name}
        disabled={full}
        onChange={(e) => setName(e.target.value)}
      />
      <button type="submit" className="button button-primary" disabled={full || busy !== null || !name.trim()}>
        {busy ? <SpinnerIcon size={13} /> : <PlusIcon size={13} />}
        {t('Create list')}
      </button>
      {error && (
        <p className="form-error inline-form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function ListCard({ list, board, shares, client }: { list: OwnedList; board: BoardResponse; shares: SharesResponse | null; client: BoardClient }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [handle, setHandle] = useState('');
  const { busy, error, run, clear } = useAction(messageFor);
  useEffect(() => clear(), [handle, renaming, clear]);
  const widgets = Object.entries(shares?.widgets ?? {})
    .filter(([, audience]) => audience.lists.some((l) => l.id === list.id))
    .map(([name]) => shownTitle(board.widgets[name]?.manifest) ?? name);
  const count = list.members.length;

  return (
    <li className="list-card" data-list={list.name}>
      <header className="list-card-head">
        {renaming !== null ? (
          <form
            className="list-rename"
            onSubmit={(event) => {
              event.preventDefault();
              void run(() => client.renameList(list.id, renaming.trim()), 'rename').then((ok) => ok && setRenaming(null));
            }}
          >
            <input
              className="input"
              aria-label={t('New name for {name}', { name: list.name })}
              maxLength={40}
              value={renaming}
              autoFocus
              onChange={(e) => setRenaming(e.target.value)}
              // Escape ends the renaming only, not the settings window it is in.
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.preventDefault();
                e.stopPropagation();
                setRenaming(null);
              }}
            />
            <button type="submit" className="button button-small button-primary" disabled={busy !== null || !renaming.trim()}>
              {t('Save')}
            </button>
            <button type="button" className="button button-small" onClick={() => setRenaming(null)}>
              {t('Cancel')}
            </button>
          </form>
        ) : (
          <>
            <div className="list-card-title">
              <h2 className="list-name">{list.name}</h2>
              <p className="list-meta">
                {peopleText(count)}
                {widgets.length > 0 && ` · ${t('sees {widgets}', { widgets: widgets.join(', ') })}`}
              </p>
            </div>
            <div className="list-card-actions">
              <button type="button" className="icon-button" aria-label={t('Rename {name}', { name: list.name })} title={t('Rename')} onClick={() => setRenaming(list.name)}>
                <PencilIcon size={14} />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={t('Delete {name}', { name: list.name })}
                title={t('Delete')}
                onClick={() => setConfirmDelete(true)}
              >
                <TrashIcon size={14} />
              </button>
            </div>
          </>
        )}
      </header>

      {confirmDelete && (
        <div className="confirm" role="group" aria-label={t('Delete {name}', { name: list.name })}>
          <p>
            {widgets.length > 0
              ? t('Delete “{name}”? Everyone on it stops seeing what you share with it.', { name: list.name })
              : t('Delete “{name}”? Nothing is shared with it.', { name: list.name })}
          </p>
          <div className="confirm-actions">
            <button type="button" className="button button-danger" disabled={busy !== null} onClick={() => void run(() => client.deleteList(list.id), 'delete')}>
              {busy === 'delete' && <SpinnerIcon size={13} />}
              {t('Delete list')}
            </button>
            <button type="button" className="button" onClick={() => setConfirmDelete(false)}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}

      {count > 0 && (
        <ul className="members">
          {list.members.map((member) => (
            <li key={member.handle} className="member">
              <span className="avatar avatar-sm" aria-hidden="true">
                {initials(member.name)}
              </span>
              <span className="member-names">
                <span className="member-name">{member.name}</span>
                <span className="member-handle">@{member.handle}</span>
              </span>
              <button
                type="button"
                className="icon-button"
                aria-label={t('Remove {person} from {list}', { person: member.name, list: list.name })}
                title={t('Remove from the list')}
                disabled={busy !== null}
                onClick={() => void run(() => client.removeMember(list.id, member.handle), `remove:${member.handle}`)}
              >
                {busy === `remove:${member.handle}` ? <SpinnerIcon size={12} /> : <CloseIcon size={12} />}
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="inline-form inline-form-small"
        onSubmit={(event) => {
          event.preventDefault();
          if (!handle.trim()) return;
          void run(() => client.addMember(list.id, handle), 'add').then((ok) => ok && setHandle(''));
        }}
      >
        <input
          className="input"
          aria-label={t('Add someone to {list} by handle', { list: list.name })}
          placeholder={t('Add someone by handle')}
          autoCapitalize="none"
          spellCheck={false}
          maxLength={PERSON_ADDRESS_MAX}
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
        />
        <button type="submit" className="button" disabled={busy !== null || !handle.trim()}>
          {busy === 'add' ? <SpinnerIcon size={13} /> : <PlusIcon size={13} />}
          {t('Add')}
        </button>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** One way somebody shares with the user by name: with them alone, or through a list, whose name stays its owner's. */
function MemberOfRow({ way, me, client }: { way: MemberOf; me: string; client: BoardClient }) {
  const { id, owner, tiles } = way;
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction(messageFor);
  const what = tiles.length > 0 ? joinAnd(tiles.map((tile) => t('“{title}”', { title: tile.title }))) : t('No tile now');
  return (
    <li className="row" data-owner={owner.handle} data-list-id={id ?? undefined}>
      <span className="row-icon" aria-hidden="true">
        <UsersIcon size={14} />
      </span>
      <span className="row-text">
        <span className="row-title">
          <span className="row-owner">{owner.name}</span> <span className="row-handle">@{owner.handle}</span>
        </span>
        <span className="row-meta">{id === null ? t('With you alone: {tiles}', { tiles: what }) : t('Through a list: {tiles}', { tiles: what })}</span>
      </span>
      {confirming ? (
        <span className="row-actions">
          <button type="button" className="button button-small button-danger" disabled={busy !== null} onClick={() => void run(() => (id === null ? client.leaveOwner(owner.handle) : client.removeMember(id, me)), 'leave')}>
            {busy && <SpinnerIcon size={12} />}
            {t('Leave')}
          </button>
          <button type="button" className="button button-small" onClick={() => setConfirming(false)}>
            {t('Stay')}
          </button>
        </span>
      ) : (
        <button type="button" className="button button-small" aria-label={t('Leave what {name} shares: {tiles}', { name: owner.name, tiles: what })} onClick={() => setConfirming(true)}>
          {t('Leave')}
        </button>
      )}
      {error && (
        <p className="form-error row-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function ShareLog({ log, board }: { log: ClientState['shareLog']; board: BoardResponse }) {
  const now = useNow();
  return (
    <section className="sub-section" aria-labelledby="share-log">
      <h2 id="share-log" className="sub-heading">
        {t('What you changed')}
      </h2>
      <p className="sub-text">{t('Every change to who sees your tiles, newest first.')}</p>
      {log === null ? (
        <p className="sub-empty">{t('Loading…')}</p>
      ) : log.length === 0 ? (
        <p className="sub-empty">{t('You have not shared anything yet.')}</p>
      ) : (
        <ol className="log">
          {log.slice(0, 50).map((entry, index) => (
            <li key={`${entry.at}:${index}`} className="log-entry">
              <span className="log-icon" aria-hidden="true">
                <CheckIcon size={12} />
              </span>
              <span className="log-text">
                <span className="log-widget">{shownTitle(board.widgets[entry.widget]?.manifest) ?? entry.widget}</span>
                {/* The hub's sentence in the page's language; an entry stored without a code, in English as stored. */}
                <span className="log-change">{saidText(entry.change, entry.changeSaid)}</span>
              </span>
              <time className="log-time" dateTime={entry.at} title={fullTime(entry.at)}>
                {relativeTime(entry.at, now)}
              </time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
