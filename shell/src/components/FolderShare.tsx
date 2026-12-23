// Sharing a folder, step 1: the folder itself is never shared, its tiles are, each with a share of its
// own as its Share dialog makes it. The folder's Share gives each of the person's own tiles in it the
// same people in one go; a tile put into the folder later is asked about once, when the rest of the
// folder is shared alike; and the receiver of several tiles in one go makes a folder of their own of
// them, from the one notice. Nothing about the folder is kept by the hub: each tile's Share shows
// and ends its share as before.

import { useEffect, useId, useRef, useState } from 'react';
import { isFolder, parseWidgetRef, tileReach, type Audience, type BoardResponse, type PinnedEntry, type PinnedFolder, type ShareAccess, type SharesResponse } from '@tilee/hub/shared';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { checkFolderName, folderKeyFor, NEW_FOLDER_SIZE, withoutTile } from '../folders.ts';
import { firstFree } from '../layout.ts';
import { t } from '../i18n/index.ts';
import { CheckIcon, GlobeIcon, SpinnerIcon, UsersIcon } from './icons.tsx';
import { Head, NameField, useModal } from './FolderDialogs.tsx';
import { AccessSelect, knownPeople, PersonField, PersonRows } from './SharePerson.tsx';
import { peopleText } from './Sharing.tsx';
import { joinAnd, shownTitle } from '../tile-names.ts';

/** A size for a tile whose manifest names none. */
const DEFAULT_SIZE = { w: 4, h: 3 };

/** What a folder's Share does with each of its tiles: shares it, or leaves it, with why. */
interface Sorted {
  own: { widget: string; title: string }[];
  left: { widget: string; title: string; why: string }[];
}

function sortTiles(folder: PinnedFolder, board: BoardResponse, state: ClientState, published: Set<string> | null): Sorted {
  const out: Sorted = { own: [], left: [] };
  for (const { widget } of folder.subTiles) {
    const ref = parseWidgetRef(widget);
    if (ref) {
      const shared = state.shared?.widgets.find((w) => w.ref === widget);
      out.left.push({ widget, title: shownTitle(shared?.manifest) ?? ref.name, why: t('{name} shares this one themself.', { name: shared?.owner.name ?? ref.owner }) });
      continue;
    }
    const manifest = board.widgets[widget]?.manifest;
    const title = shownTitle(manifest) ?? widget;
    if (tileReach(manifest) === 'owner') out.left.push({ widget, title, why: t('It shows what your assistant knows, for you alone.') });
    else if (tileReach(manifest) === 'page') out.left.push({ widget, title, why: t('A site is shown to others only on your page.') });
    else if (published !== null && !published.has(widget)) out.left.push({ widget, title, why: t('Your agent has not committed it yet.') });
    else out.own.push({ widget, title });
  }
  return out;
}

/** The folder's Share: one choice of people, then each of the person's own tiles in it is shared with them. */
export function FolderShareDialog({ folder, name, board, state, client, onClose }: { folder: PinnedFolder; name: string; board: BoardResponse; state: ClientState; client: BoardClient; onClose: () => void }) {
  const modal = useModal(onClose);
  const titleId = useId();
  const [published, setPublished] = useState<Set<string> | null>(null);
  const [chosen, setChosen] = useState<{ id: string; access: ShareAccess }[]>([]);
  const [persons, setPersons] = useState<{ handle: string; name: string; access: ShareAccess }[]>([]);
  const [instance, setInstance] = useState<false | ShareAccess>(false);
  const personField = useRef<HTMLInputElement>(null);
  const known = knownPeople(state);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shared, setShared] = useState<number | null>(null);
  const lists = state.lists?.owned ?? null;
  useEffect(() => {
    void client.loadLists();
    // Who shares the tiles of others in it, by name.
    void client.loadShared();
    let active = true;
    client.publishedNames().then(
      (names) => active && setPublished(names),
      () => active && setPublished(new Set()),
    );
    return () => {
      active = false;
    };
  }, [client]);
  const { own, left } = sortTiles(folder, board, state, published);
  const nobody = persons.length === 0 && chosen.length === 0 && instance === false;

  const share = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.shareTiles(
        own.map((tile) => tile.widget),
        { lists: chosen, persons: persons.map(({ handle, access }) => ({ handle, access })), instance },
      );
      setShared(own.length);
    } catch (failure) {
      setError(errorSentence(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog {...modal} className="dialog folder-dialog folder-share-dialog" aria-labelledby={titleId} data-testid="folder-share">
      <div className="dialog-body">
        <Head id={titleId} title={t('Share the tiles of “{folder}”', { folder: name })} lead={t('Each of your tiles in it is shared with the people you choose, as if you shared it on its own. The folder itself is not shared.')} onClose={onClose} />
        <section className="share-section" aria-label={t('People')}>
          {shared === null && (
            // Only chosen here: whether a handle typed by hand is somebody's is said when it is shared.
            <PersonField
              field={personField}
              known={known}
              suggest={known.filter((person) => !persons.some((p) => p.handle === person.handle))}
              serverName={state.server}
              disabled={busy}
              action={t('Add')}
              onShare={async (handle, access) => setPersons([...persons.filter((p) => p.handle !== handle), { handle, name: known.find((p) => p.handle === handle)?.name ?? `@${handle}`, access }])}
            />
          )}
          <PersonRows
            persons={persons}
            disabled={busy || shared !== null}
            onAccess={(handle, access) => setPersons(persons.map((p) => (p.handle === handle ? { ...p, access } : p)))}
            onStop={(handle) => {
              setPersons(persons.filter((p) => p.handle !== handle));
              personField.current?.focus();
            }}
          />
          {lists === null ? (
            <p className="share-hint">{t('Loading your lists…')}</p>
          ) : (
            <ul className="share-options">
              {lists.map((list) => {
                const access = chosen.find((l) => l.id === list.id)?.access ?? null;
                return (
                  <li key={list.id} className="share-row" data-list={list.name}>
                    <label className="share-option">
                      <input
                        type="checkbox"
                        checked={access !== null}
                        disabled={busy || shared !== null}
                        onChange={() => setChosen(access !== null ? chosen.filter((l) => l.id !== list.id) : [...chosen, { id: list.id, access: 'view' }])}
                      />
                      <span className="share-option-icon" aria-hidden="true">
                        <UsersIcon size={14} />
                      </span>
                      <span className="share-option-text">
                        <span className="share-option-name">{list.name}</span>
                        <span className="share-option-meta">{peopleText(list.members.length)}</span>
                      </span>
                    </label>
                    {access !== null && (
                      <AccessSelect
                        value={access}
                        label={t('What {list} may do', { list: list.name })}
                        disabled={busy || shared !== null}
                        onChange={(next) => setChosen(chosen.map((l) => (l.id === list.id ? { id: l.id, access: next } : l)))}
                      />
                    )}
                  </li>
                );
              })}
              <li className="share-row">
                <label className="share-option">
                  <input type="checkbox" checked={instance !== false} disabled={busy || shared !== null} onChange={() => setInstance(instance === false ? 'view' : false)} />
                  <span className="share-option-icon" aria-hidden="true">
                    <GlobeIcon size={14} />
                  </span>
                  <span className="share-option-text">
                    <span className="share-option-name">{t('Everyone on this server')}</span>
                    <span className="share-option-meta">{t('Every person with an account here')}</span>
                  </span>
                </label>
                {instance !== false && <AccessSelect value={instance} label={t('What everyone on this server may do')} disabled={busy || shared !== null} onChange={setInstance} />}
              </li>
            </ul>
          )}
        </section>
        {published === null ? (
          <p className="share-hint">{t('Loading…')}</p>
        ) : (
          <section className="share-section folder-share-tiles" aria-label={t('Tiles')}>
            <p className="copy-subhead">{own.length > 0 ? t('It shares:') : t('None of the tiles in it can be shared this way.')}</p>
            {own.length > 0 && (
              <ul className="folder-share-list" data-testid="folder-share-own">
                {own.map((tile) => (
                  <li key={tile.widget} data-widget={tile.widget}>
                    {tile.title}
                  </li>
                ))}
              </ul>
            )}
            {left.length > 0 && (
              <>
                <p className="copy-subhead">{t('Not shared this way:')}</p>
                <ul className="folder-share-list" data-testid="folder-share-left">
                  {left.map((tile) => (
                    <li key={tile.widget} data-widget={tile.widget}>
                      {tile.title}
                      <span className="share-hint"> {tile.why}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="share-hint">{t('Each tile keeps what it is shared with besides. To stop sharing a tile, open its own Share: there is no unsharing a folder as a whole.')}</p>
          </section>
        )}
        {shared !== null && (
          <p className="share-status" role="status">
            <CheckIcon size={12} /> {t('{n} tile is shared with them now.|{n} tiles are shared with them now.', { n: shared })}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          {shared !== null ? (
            <button type="button" className="button button-primary" onClick={onClose}>
              {t('Done')}
            </button>
          ) : (
            <>
              <button type="button" className="button" onClick={onClose}>
                {t('Cancel')}
              </button>
              <button type="button" className="button button-primary" disabled={nobody || busy || own.length === 0 || published === null} onClick={() => void share()}>
                {busy && <SpinnerIcon size={13} />}
                {t('Share {n} tile|Share {n} tiles', { n: own.length })}
              </button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

/** Whom a tile is shared with by name, by list and as users of the server: what a folder's tiles can have alike. */
type SharedAlike = Pick<Audience, 'lists' | 'persons' | 'instance'>;

/** One tile's sharing as a key: its people and lists with what each may do, and everyone on the server. */
function shareKey(audience: SharedAlike): string {
  const persons = (audience.persons ?? []).map((one) => `${one.handle}:${one.access}`).sort();
  const lists = audience.lists.map((one) => `${one.id}:${one.access}`).sort();
  return JSON.stringify([persons, lists, audience.instance]);
}

/**
 * Whom a tile just put into the folder would be shared with to be like the rest: the people every
 * other own tile of the folder is shared with, when they are all shared alike and with someone; null
 * when they are not, when there is no other own tile, or when the tile has all of it already.
 */
export function folderAudience(folder: PinnedFolder, added: string, board: BoardResponse, shares: SharesResponse | null): SharedAlike | null {
  if (!shares || parseWidgetRef(added) || tileReach(board.widgets[added]?.manifest) !== 'anyone') return null;
  const others = folder.subTiles.map((s) => s.widget).filter((w) => w !== added && !parseWidgetRef(w) && tileReach(board.widgets[w]?.manifest) === 'anyone');
  if (others.length === 0) return null;
  const nobody: SharedAlike = { lists: [], instance: false };
  const audiences = others.map((w) => shares.widgets[w] ?? nobody);
  const first = audiences[0]!;
  const persons = first.persons ?? [];
  if (persons.length === 0 && first.lists.length === 0 && first.instance === false) return null;
  if (audiences.some((a) => shareKey(a) !== shareKey(first))) return null;
  const has = shares.widgets[added] ?? nobody;
  const covered =
    persons.every((p) => (has.persons ?? []).some((h) => h.handle === p.handle && h.access === p.access)) &&
    first.lists.every((l) => has.lists.some((h) => h.id === l.id && h.access === l.access)) &&
    (first.instance === false || has.instance === first.instance);
  return covered ? null : { lists: first.lists, persons, instance: first.instance };
}

/** Asked once, where the page puts a tile into a folder whose other tiles are shared alike. */
export function ShareLikeFolderDialog({
  widget,
  title,
  folder,
  audience,
  client,
  onClose,
}: {
  widget: string;
  title: string;
  folder: string;
  audience: SharedAlike;
  client: BoardClient;
  onClose: () => void;
}) {
  const modal = useModal(onClose);
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const persons = audience.persons ?? [];
  const who = [...persons.map((p) => p.name), ...audience.lists.map((l) => l.name), ...(audience.instance ? [t('everyone on this server')] : [])];
  const yes = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.shareTiles([widget], {
        lists: audience.lists.map((l) => ({ id: l.id, access: l.access })),
        persons: persons.map((p) => ({ handle: p.handle, access: p.access })),
        instance: audience.instance,
      });
      onClose();
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return (
    <dialog {...modal} className="dialog folder-dialog" aria-labelledby={titleId} data-testid="share-like-folder">
      <div className="dialog-body">
        <Head id={titleId} title={t('Share “{tile}” with the same people as the rest of “{folder}”?', { tile: title, folder })} lead={t('That is {who}.', { who: joinAnd(who) })} onClose={onClose} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <footer className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('Not now')}
          </button>
          <button type="button" className="button button-primary" disabled={busy} onClick={() => void yes()}>
            {busy && <SpinnerIcon size={13} />}
            {t('Share it')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

/**
 * The board with a new folder named `name` that holds `refs` (tiles shared with the person), at the
 * board's first free spot; a ref that stood elsewhere on the board moves into it.
 */
export function withSharedFolder(pinned: readonly PinnedEntry[], refs: readonly { ref: string; size: { w: number; h: number } }[], key: string, name: string): PinnedEntry[] {
  let next: PinnedEntry[] = [...pinned];
  for (const { ref } of refs) next = withoutTile(next, ref);
  const subTiles: { widget: string; x: number; y: number; w: number; h: number }[] = [];
  for (const { ref, size } of refs) subTiles.push({ widget: ref, ...firstFree(subTiles, size) });
  return [...next, { folder: key, groupTitle: name, ...firstFree(next, NEW_FOLDER_SIZE), subTiles }];
}

/** The receiver's folder of tiles shared with them in one go: its name, the owner's folder's to start with. */
export function SharedFolderDialog({
  owner,
  tiles,
  name: start,
  board,
  state,
  client,
  onClose,
}: {
  owner: string;
  tiles: { ref: string; title: string }[];
  name: string;
  board: BoardResponse;
  state: ClientState;
  client: BoardClient;
  onClose: () => void;
}) {
  const modal = useModal(onClose);
  const titleId = useId();
  const [name, setName] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checked = checkFolderName(name);
  const make = async () => {
    if (checked === null) return;
    setBusy(true);
    setError(null);
    const pinned = board.board.pinned;
    const taken = new Set([...Object.keys(board.widgets), ...pinned.filter(isFolder).map((f) => f.folder)]);
    const refs = tiles.map((tile) => ({ ref: tile.ref, size: state.shared?.widgets.find((w) => w.ref === tile.ref)?.manifest.size ?? DEFAULT_SIZE }));
    try {
      await client.saveLayout(withSharedFolder(pinned, refs, folderKeyFor(checked, taken), checked));
      onClose();
    } catch (failure) {
      setError(errorSentence(failure));
      setBusy(false);
    }
  };
  return (
    <dialog {...modal} className="dialog folder-dialog" aria-labelledby={titleId} data-testid="shared-folder">
      <div className="dialog-body">
        <Head id={titleId} title={t('A folder for the tiles from {name}', { name: owner })} lead={joinAnd(tiles.map((tile) => `“${tile.title}”`))} onClose={onClose} />
        <form
          className="folder-new"
          onSubmit={(event) => {
            event.preventDefault();
            void make();
          }}
        >
          <NameField label={t('Name of the folder')} value={name} onChange={setName} />
          <p className="share-hint">{t('The folder is yours: arrange it as you like. The tiles stay {name}’s, and go when {name} stops sharing them.', { name: owner })}</p>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <footer className="dialog-foot">
            <button type="button" className="button" onClick={onClose}>
              {t('Cancel')}
            </button>
            <button type="submit" className="button button-primary" disabled={checked === null || busy}>
              {busy && <SpinnerIcon size={13} />}
              {t('Make the folder')}
            </button>
          </footer>
        </form>
      </div>
    </dialog>
  );
}
