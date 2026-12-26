// Sharing a folder: the folder itself is never shared, its tiles are, each with a share of its own as its Share dialog
// makes it. The folder's Share gives each of the person's own tiles in it the same people in one go; a tile put into the
// folder later is asked about once (ShareLikeFolder.tsx); and the receiver of several tiles in one go makes a folder of
// their own of them (SharedFolder.tsx). Nothing about the folder is kept by the hub: each tile's Share shows and ends
// its share as before.

import { useEffect, useId, useRef, useState } from 'react';
import { useAction } from '../action.ts';
import { CheckIcon, SpinnerIcon } from '../components/icons.tsx';
import { LoadingRows } from '../components/Skeleton.tsx';
import { useAccount } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { useKept, type ShareAccess, type SharedWidgets, type BoardResponse } from '../server/index.ts';
import { parseWidgetRef, tileReach, type PinnedFolder } from '../shared/index.ts';
import { shownTitle } from '../tile/index.ts';
import { ListRows, PersonRows } from './Audience.tsx';
import { PersonField } from './PersonField.tsx';
import { finishedTiles, lists, shared, shareTiles, useKnownPeople } from './shares.ts';
import { useSurroundings } from './surroundings.ts';

/** What a folder's Share does with each of its tiles: shares it, or leaves it, with why. */
interface Sorted {
  own: { widget: string; title: string }[];
  left: { widget: string; title: string; why: string }[];
}

function sortTiles(folder: PinnedFolder, board: BoardResponse, ofOthers: SharedWidgets | null, finished: ReadonlySet<string> | null): Sorted {
  const out: Sorted = { own: [], left: [] };
  for (const { widget } of folder.subTiles) {
    const ref = parseWidgetRef(widget);
    if (ref) {
      const theirs = ofOthers?.widgets.find((tile) => tile.ref === widget);
      out.left.push({ widget, title: shownTitle(theirs?.manifest) ?? ref.name, why: t('{name} shares this one themself.', { name: theirs?.owner.name ?? ref.owner }) });
      continue;
    }
    const manifest = board.widgets[widget]?.manifest;
    const title = shownTitle(manifest) ?? widget;
    if (tileReach(manifest) === 'owner') out.left.push({ widget, title, why: t('It is for you alone.') });
    else if (tileReach(manifest) === 'page') out.left.push({ widget, title, why: t('A site is shown to others only on your page.') });
    else if (finished !== null && !finished.has(widget)) out.left.push({ widget, title, why: t('The builder is still working on it.') });
    else out.own.push({ widget, title });
  }
  return out;
}

/** The tiles of a folder, sorted; `known`: which of them the builder finished. */
function useSorted(folder: PinnedFolder): Sorted & { known: boolean } {
  const { board } = useSurroundings();
  const ofOthers = useKept(shared).value;
  const [finished, setFinished] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    // Who shares the tiles of others in it, by name.
    void shared.load();
    let here = true;
    finishedTiles().then(
      (tiles) => here && setFinished(tiles),
      () => here && setFinished(new Set()),
    );
    return () => {
      here = false;
    };
  }, []);
  return { ...sortTiles(folder, board, ofOthers, finished), known: finished !== null };
}

/** The folder's Share: one choice of people, then each of the person's own tiles in it is shared with them. */
export function FolderShareDialog({ folder, name, onClose }: { folder: PinnedFolder; name: string; onClose: () => void }) {
  const server = useAccount()?.server ?? null;
  const modal = useModal(onClose);
  const titleId = useId();
  const [chosen, setChosen] = useState<{ id: string; access: ShareAccess }[]>([]);
  const [persons, setPersons] = useState<{ handle: string; name: string; access: ShareAccess }[]>([]);
  const [instance, setInstance] = useState<false | ShareAccess>(false);
  const personField = useRef<HTMLInputElement>(null);
  const known = useKnownPeople();
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<number | null>(null);
  const owned = useKept(lists).value?.owned ?? null;
  useEffect(() => void lists.load(), []);
  const tiles = useSorted(folder);
  const { own } = tiles;
  const nobody = persons.length === 0 && chosen.length === 0 && instance === false;
  const still = busy !== null || done !== null;
  const share = () =>
    run(async () => {
      await shareTiles(
        own.map((tile) => tile.widget),
        { lists: chosen, persons: persons.map(({ handle, access }) => ({ handle, access })), instance },
      );
      setDone(own.length);
    });

  return (
    <dialog {...modal} className="dialog folder-dialog folder-share-dialog" aria-labelledby={titleId} data-testid="folder-share">
      <div className="dialog-body">
        <Head id={titleId} title={t('Share the tiles of “{folder}”', { folder: name })} hint={<><p>{t('Each of your tiles in it is shared with the people you choose, as if you shared it on its own. The folder itself is not shared.')}</p><p>{t('Each tile keeps what it is shared with besides. To stop sharing a tile, open its own Share.')}</p></>} onClose={onClose} />
        <section className="share-section" aria-label={t('People')}>
          {done === null && (
            // Only chosen here: whether a handle typed by hand is somebody's is said when it is shared.
            <PersonField
              field={personField}
              known={known}
              suggest={known.filter((person) => !persons.some((p) => p.handle === person.handle))}
              serverName={server}
              disabled={busy !== null}
              action={t('Add')}
              onShare={async (handle, access) => setPersons([...persons.filter((p) => p.handle !== handle), { handle, name: known.find((p) => p.handle === handle)?.name ?? `@${handle}`, access }])}
            />
          )}
          <PersonRows
            persons={persons}
            disabled={still}
            onAccess={(handle, access) => setPersons(persons.map((p) => (p.handle === handle ? { ...p, access } : p)))}
            onStop={(handle) => {
              setPersons(persons.filter((p) => p.handle !== handle));
              personField.current?.focus();
            }}
          />
          <ListRows lists={owned} chosen={chosen} instance={instance} disabled={still} onLists={setChosen} onInstance={setInstance} />
        </section>
        {tiles.known ? <WhatGoes tiles={tiles} /> : <LoadingRows />}
        {done !== null && (
          <p className="share-status" role="status">
            <CheckIcon size={12} /> {t('{n} tile is shared with them now.|{n} tiles are shared with them now.', { n: done })}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {done === null && (
          <footer className="dialog-foot">
            <button type="button" className="button" onClick={onClose}>
              {t('Cancel')}
            </button>
            <button type="button" className="button button-primary" disabled={nobody || busy !== null || own.length === 0 || !tiles.known} onClick={() => void share()}>
              {busy && <SpinnerIcon size={13} />}
              {t('Share {n} tile|Share {n} tiles', { n: own.length })}
            </button>
          </footer>
        )}
      </div>
    </dialog>
  );
}

function WhatGoes({ tiles: { own, left } }: { tiles: Sorted }) {
  return (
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
    </section>
  );
}
