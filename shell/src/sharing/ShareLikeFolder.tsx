// Asked once, where the page puts a tile into a folder whose other tiles are all shared with the same people: whether it
// is to be shared with them too.

import { useId } from 'react';
import { SpinnerIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import type { Audience } from '../server/index.ts';
import { parseWidgetRef, tileReach, type BoardResponse, type PinnedFolder } from '../shared/index.ts';
import { joinAnd } from '../tile/index.ts';
import { shares, shareTiles } from './shares.ts';
import { useSurroundings } from './surroundings.ts';
import { useLastStep } from './use-last-step.ts';

/** Whom a tile is shared with by name, by list and as users of the server: what a folder's tiles can have alike. */
type SharedAlike = Pick<Audience, 'lists' | 'persons' | 'instance'>;

const NOBODY: SharedAlike = { lists: [], instance: false };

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
function audienceOfRest(folder: PinnedFolder, added: string, board: BoardResponse): SharedAlike | null {
  const all = shares.get().value;
  if (!all || parseWidgetRef(added) || tileReach(board.widgets[added]?.manifest) !== 'anyone') return null;
  const others = folder.subTiles.map((s) => s.widget).filter((w) => w !== added && !parseWidgetRef(w) && tileReach(board.widgets[w]?.manifest) === 'anyone');
  if (others.length === 0) return null;
  const audiences = others.map((w) => all.widgets[w] ?? NOBODY);
  const first = audiences[0]!;
  const persons = first.persons ?? [];
  if (persons.length === 0 && first.lists.length === 0 && first.instance === false) return null;
  if (audiences.some((a) => shareKey(a) !== shareKey(first))) return null;
  const has = all.widgets[added] ?? NOBODY;
  const covered =
    persons.every((p) => (has.persons ?? []).some((h) => h.handle === p.handle && h.access === p.access)) &&
    first.lists.every((l) => has.lists.some((h) => h.id === l.id && h.access === l.access)) &&
    (first.instance === false || has.instance === first.instance);
  return covered ? null : { lists: first.lists, persons, instance: first.instance };
}

/** Whether the person is to be asked about a tile that was just put into the folder. */
export const sharedUnlikeFolder = (folder: PinnedFolder, added: string, board: BoardResponse): boolean => audienceOfRest(folder, added, board) !== null;

export function ShareLikeFolderDialog({ widget, title, folder, folderName, onClose }: { widget: string; title: string; folder: PinnedFolder; folderName: string; onClose: () => void }) {
  const { board } = useSurroundings();
  const modal = useModal(onClose);
  const titleId = useId();
  const { busy, error, run } = useLastStep(onClose);
  const { lists, persons = [], instance } = audienceOfRest(folder, widget, board) ?? NOBODY;
  const who = [...persons.map((p) => p.name), ...lists.map((l) => l.name), ...(instance ? [t('everyone on this server')] : [])];
  const yes = () =>
    run(() =>
      shareTiles([widget], {
        lists: lists.map((l) => ({ id: l.id, access: l.access })),
        persons: persons.map((p) => ({ handle: p.handle, access: p.access })),
        instance,
      }),
    );
  return (
    <dialog {...modal} className="dialog folder-dialog" aria-labelledby={titleId} data-testid="share-like-folder">
      <div className="dialog-body">
        <Head id={titleId} title={t('Share “{tile}” with the same people as the rest of “{folder}”?', { tile: title, folder: folderName })} lead={t('That is {who}.', { who: joinAnd(who) })} onClose={onClose} />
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
