// The list of conversations, the newest first, with what can be done to one, and at its foot who is signed in.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BoardMark, CloseIcon, MoreIcon, NewTalkIcon, PencilIcon, SignOutIcon, TrashIcon } from '../parts/icons.tsx';
import { Head, useModal } from '../parts/Dialog.tsx';
import { MenuPopover, type MenuEntry } from '../parts/MenuPopover.tsx';
import { hasBoards } from '../parts/has-boards.ts';
import { showPageEdge } from '../parts/hooks.ts';
import { initials } from '../parts/people.ts';
import { LoadingRows } from '../parts/Skeleton.tsx';
import { signOut, useAccount } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { errorSentence, type Talk, type Talks } from '../server/index.ts';
import { settingsPath } from '../words/settings-place.ts';
import { remove, rename } from './talks.ts';

const DAY = 24 * 60 * 60 * 1000;

/** The conversations by when something was said in them last. */
function byDay(talks: readonly Talk[]): [string, Talk[]][] {
  const today = new Date().setHours(0, 0, 0, 0);
  const nameOf = (at: number) => (at >= today ? t('Today') : at >= today - DAY ? t('Yesterday') : at >= today - 7 * DAY ? t('Last 7 days') : t('Earlier'));
  const groups = new Map<string, Talk[]>();
  for (const talk of talks) {
    const name = nameOf(Date.parse(talk.at));
    groups.set(name, [...(groups.get(name) ?? []), talk]);
  }
  return [...groups];
}

interface Props {
  /** Null while it loads. */
  all: Talks | null;
  open: string | null;
  /** On a phone: whether it lies over the conversation. */
  isOpen: boolean;
  onGo: (talk: string | null) => void;
  onClose: () => void;
}

export function TalkList({ all, open, isOpen, onGo, onClose }: Props) {
  const [removing, setRemoving] = useState<Talk | null>(null);
  // The list and the conversation have a ground of their own each.
  useLayoutEffect(showPageEdge, [isOpen]);
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);
  return (
    <>
      <div className="talk-shade" data-open={isOpen ? '' : undefined} onClick={onClose} />
      <nav className="talk-list" data-open={isOpen ? '' : undefined} aria-label={t('Conversations')}>
        <div className="talk-list-head">
          <span className="talk-brand">
            <BoardMark size={20} />
            {t('Chat')}
          </span>
          <button type="button" className="icon-button talk-close" aria-label={t('Close')} onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </div>
        <button type="button" className="talk-new" aria-current={open === null ? 'page' : undefined} onClick={() => onGo(null)}>
          <NewTalkIcon size={16} />
          {t('New conversation')}
        </button>
        <div className="talk-scroll">
          {all === null ? (
            <LoadingRows />
          ) : (
            byDay(all.talks).map(([name, talks]) => (
              <section key={name}>
                <h2 className="talk-day">{name}</h2>
                <ul>
                  {talks.map((talk) => (
                    <Row key={talk.id} talk={talk} isOpen={talk.id === open} onGo={() => onGo(talk.id)} onRemove={() => setRemoving(talk)} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        <Person />
      </nav>
      {removing && (
        <RemoveDialog
          talk={removing}
          onClose={() => setRemoving(null)}
          onRemoved={() => {
            if (removing.id === open) onGo(null);
            setRemoving(null);
          }}
        />
      )}
    </>
  );
}

function Row({ talk: { id, title }, isOpen, onGo, onRemove }: { talk: Talk; isOpen: boolean; onGo: () => void; onRemove: () => void }) {
  const [does, setDoes] = useState<'nothing' | 'menu' | 'renames'>('nothing');
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setDoes((now) => (now === 'menu' ? 'nothing' : now)), []);
  const closeAndReturn = useCallback(() => {
    close();
    button.current?.focus();
  }, [close]);
  if (does === 'renames') return <Rename id={id} title={title} onDone={() => setDoes('nothing')} />;
  const entries: MenuEntry[] = [
    { key: 'rename', label: t('Rename'), icon: <PencilIcon size={14} />, onSelect: () => setDoes('renames') },
    { key: 'delete', label: t('Delete…'), icon: <TrashIcon size={14} />, onSelect: onRemove },
  ];
  return (
    <li className="talk-row" data-open={isOpen ? '' : undefined} data-menu={does === 'menu' ? '' : undefined}>
      <a
        href={`/chat/${id}`}
        className="talk-link"
        aria-current={isOpen ? 'page' : undefined}
        title={title}
        onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onGo();
        }}
      >
        {title}
      </a>
      <button
        ref={button}
        type="button"
        className="icon-button talk-more"
        data-talk={id}
        aria-haspopup="menu"
        aria-expanded={does === 'menu'}
        aria-label={t('More about “{title}”', { title })}
        onClick={() => setDoes((now) => (now === 'menu' ? 'nothing' : 'menu'))}
      >
        <MoreIcon size={15} />
      </button>
      {does === 'menu' && <MenuPopover ref={menu} label={title} className="talk-row-menu" toggle={`.talk-more[data-talk="${id}"]`} groups={[entries]} onClose={close} onEscape={closeAndReturn} />}
    </li>
  );
}

function Rename({ id, title, onDone }: { id: string; title: string; onDone: () => void }) {
  const [typed, setTyped] = useState(title);
  const isOver = useRef(false);
  const save = () => {
    if (isOver.current) return;
    isOver.current = true;
    const next = typed.trim();
    // The list says it is as it was when that did not work.
    if (next && next !== title) void rename(id, next).catch(() => {});
    onDone();
  };
  return (
    <li className="talk-row" data-renames="">
      <input
        className="input talk-rename"
        aria-label={t('Name of the conversation')}
        value={typed}
        maxLength={80}
        autoFocus
        onFocus={(event) => event.target.select()}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') save();
          else if (event.key === 'Escape') {
            isOver.current = true;
            onDone();
          }
        }}
      />
    </li>
  );
}

function RemoveDialog({ talk: { id, title }, onClose, onRemoved }: { talk: Talk; onClose: () => void; onRemoved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const modal = useModal(onClose);
  return (
    <dialog {...modal} className="dialog" aria-labelledby="talk-remove">
      <Head id="talk-remove" title={t('Delete this conversation?')} lead={t('“{title}” will be deleted for good.', { title })} onClose={onClose} />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <footer className="dialog-foot">
        <button type="button" className="button" onClick={onClose}>
          {t('Cancel')}
        </button>
        <button
          type="button"
          className="button button-danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            remove(id).then(onRemoved, (failure: unknown) => {
              setBusy(false);
              setError(errorSentence(failure));
            });
          }}
        >
          {t('Delete')}
        </button>
      </footer>
    </dialog>
  );
}

/** Who is signed in, and the ways out of the chat. */
function Person() {
  const me = useAccount();
  const [isBusy, setBusy] = useState(false);
  if (!me) return null;
  return (
    <div className="talk-person">
      <span className="avatar" aria-hidden="true">
        {initials(me.user.name)}
      </span>
      <span className="talk-person-name">{me.user.name}</span>
      {/* Another page with a policy of its own: it is loaded anew. Where nobody has a board there are only the settings. */}
      <a className="talk-leads-to" href={hasBoards ? '/' : settingsPath(null)}>
        {hasBoards ? t('To the board') : t('Settings')}
      </a>
      <button
        type="button"
        className="icon-button"
        aria-label={t('Sign out')}
        title={t('Sign out')}
        disabled={isBusy}
        onClick={() => {
          setBusy(true);
          void signOut('/chat').finally(() => setBusy(false));
        }}
      >
        <SignOutIcon size={15} />
      </button>
    </div>
  );
}
