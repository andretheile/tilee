// What the page does besides on a wall (wall.ts), over whatever page shows: the way out, a screen that
// stays awake, black at night, "As of 23:10" while what shows may be old, the way back to the hub
// after an outage of any length, and the reload after an update. One clock, once a second, drives all of it.
//
// Touches: a press inside a tile's frame never reaches the page, but it counts as the person's action
// in the page too (`userActivation`, active for some seconds after it), so the clock asks for that. A
// browser without it knows only the presses on the page itself.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ReachBanner } from '../parts/Connection.tsx';
import { ExpandIcon, MoreIcon, ShrinkIcon, WarningIcon } from '../parts/icons.tsx';
import { formatDate, t } from '../i18n/index.ts';
import { reloadWall } from '../parts/page-build.ts';
import { Head, useModal } from '../parts/Dialog.tsx';
import { hubFetch } from '../server/index.ts';
import { canStayAwake, chooseWall, isNight, readNight, screenHint } from '../parts/wall.ts';
import { auth, connection, reconnect } from './session.ts';

/** How long the way out shows after a touch. */
const BUTTON_MS = 6_000;
/** How long a touch shows the board at night, and how long the open way out waits for a press. */
const AWAKE_MS = 60_000;
/** After the touch that ends the black: a second tap of the same hand still reaches nothing under it. */
const SHIELD_MS = 700;
/** How often the wall asks whether the hub answers, for its screen lock, and for the new page. */
const ASK_MS = 30_000;
/** What shows was confirmed longer ago than this: the wall says since when. */
const OLD_MS = 90_000;

/** The page loaded by itself (its reload after an update), not by a person: at night it stays black then. */
const cameByItself = (): boolean => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload';

/** Runs `does` at once, then as long as the wall is there every half minute, and when it is seen again. */
function useAsking(does: () => void): void {
  const latest = useRef(does);
  latest.current = does;
  useEffect(() => {
    const ask = () => latest.current();
    const onVisible = () => document.visibilityState === 'visible' && ask();
    ask();
    const clock = window.setInterval(ask, ASK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(clock);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}

/** Keeps the screen on; says whether the browser does so. It takes that away when the page is hidden, and may refuse it (a low battery). */
function useStaysAwake(): boolean {
  const [awake, setAwake] = useState(false);
  const lock = useRef<WakeLockSentinel | null>(null);
  const isOver = useRef(false);
  const stayAwake = async () => {
    if (!canStayAwake || (lock.current && !lock.current.released) || document.visibilityState !== 'visible') return;
    lock.current = await navigator.wakeLock.request('screen').catch(() => null);
    if (isOver.current) void lock.current?.release();
    else setAwake(lock.current !== null);
  };
  useAsking(() => void stayAwake());
  useEffect(() => {
    isOver.current = false;
    return () => {
      isOver.current = true;
      void lock.current?.release();
    };
  }, []);
  return awake;
}

/** When the hub last answered while its event stream was up. It is asked by the way, and the stream opened anew where that is dead. */
function useConfirmed(loadedAt: number): RefObject<number> {
  const stream = connection.use();
  const confirmed = useRef(loadedAt);
  /** The hub did not answer since: a stream that still looks alive may have died with the network. */
  const missed = useRef(false);
  // The event stream (re)opened: the page asks for everything again by itself.
  useEffect(() => {
    if (stream !== 'live') return;
    confirmed.current = Date.now();
    missed.current = false;
  }, [stream]);
  const asking = useRef(false);
  const hubAnswers = async () => {
    if (asking.current || auth.get() === 'signed-out') return;
    asking.current = true;
    try {
      const answer = await hubFetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
      if (!answer.ok) return;
      const live = connection.get() === 'live' && !missed.current;
      if (live) confirmed.current = Date.now();
      else if (missed.current || Date.now() - confirmed.current > OLD_MS) reconnect();
    } catch {
      missed.current = true;
    } finally {
      asking.current = false;
    }
  };
  useAsking(() => void hubAnswers());
  return confirmed;
}

export function Wall() {
  const [signedIn, stream] = [auth.use(), connection.use()];
  const [night] = useState(readNight);
  const [button, setButton] = useState(false);
  const [black, setBlack] = useState(false);
  const [open, setOpen] = useState(false);
  /** Since when what shows is not confirmed any more; null while it is current. */
  const [oldSince, setOldSince] = useState<number | null>(null);
  const [loadedAt] = useState(() => Date.now());
  const touched = useRef(cameByItself() ? 0 : loadedAt);
  const awake = useStaysAwake();
  const confirmed = useConfirmed(loadedAt);
  useAsking(() => void reloadWall(Date.now() - Math.max(touched.current, loadedAt)));

  const tick = useRef(() => {});
  tick.current = () => {
    const now = Date.now();
    if (navigator.userActivation?.isActive) touched.current = now;
    const untouched = now - touched.current;
    setButton(untouched < BUTTON_MS);
    setBlack(isNight(night, new Date(now)) && untouched >= AWAKE_MS);
    if (untouched >= AWAKE_MS) setOpen(false);
    setOldSince(now - confirmed.current > OLD_MS ? confirmed.current : null);
  };
  const touch = useCallback(() => {
    touched.current = Date.now();
    tick.current();
  }, []);
  useEffect(() => {
    const clock = window.setInterval(() => tick.current(), 1000);
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    return () => {
      window.clearInterval(clock);
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
    };
  }, [touch]);
  // At once, and when the stream comes back, not only with the next second.
  useEffect(() => tick.current(), [stream]);

  return (
    <>
      <button type="button" className="to-top wall-button" data-floats="" data-shown={button ? '' : undefined} aria-label={t('Wall mode')} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <MoreIcon size={16} />
      </button>
      {signedIn === 'signed-in' ? oldSince !== null && <Old since={oldSince} /> : <ReachBanner />}
      {signedIn === 'signed-out' && (
        <p className="wall-signed-out" role="status">
          {t('This screen is not signed in. Somebody has to sign in here, then it shows the board again.')}
        </p>
      )}
      {open && !black && <WayOut awake={awake} onClose={() => setOpen(false)} />}
      <Dark black={black} onTouch={touch} />
    </>
  );
}

/** "As of 23:10", with the day once that is not today. */
function Old({ since }: { since: number }) {
  const today = new Date(since).toDateString() === new Date().toDateString();
  const time = formatDate(since, today ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'long', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="reach-banner wall-old" role="status" data-testid="wall-old">
      <WarningIcon size={13} />
      <span>{t('As of {time}. Waiting for the connection…', { time })}</span>
    </div>
  );
}

/** What the button in the corner opens: full screen where the browser can, and the way out of the wall mode. */
function WayOut({ awake, onClose }: { awake: boolean; onClose: () => void }) {
  const modal = useModal(onClose);
  const heading = useId();
  const full = document.fullscreenElement !== null;
  const toggleFull = () => {
    void (full ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
    onClose();
  };
  return (
    <dialog {...modal} className="dialog folder-dialog wall-out" aria-labelledby={heading}>
      <div className="dialog-body">
        <Head id={heading} title={t('Wall mode')} onClose={onClose} />
        {!awake && <p className="field-hint">{screenHint()}</p>}
        {document.fullscreenEnabled && (
          <button type="button" className="button button-block" onClick={toggleFull}>
            {full ? <ShrinkIcon size={14} /> : <ExpandIcon size={14} />}
            {full ? t('Leave full screen') : t('Full screen')}
          </button>
        )}
        <button type="button" className="button button-block" onClick={() => chooseWall(false)}>
          {t('Leave the wall mode')}
        </button>
      </div>
    </dialog>
  );
}

/**
 * The black page at night: a modal dialog, so that nothing under it, an opened tile and the tiles'
 * frames included, gets a press or a key. The touch that ends it is its own from beginning to end,
 * and it stays a moment longer, unseen, for the second tap of a hand that gropes in the dark.
 */
function Dark({ black, onTouch }: { black: boolean; onTouch: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [there, setThere] = useState(black);
  const [presses, setPresses] = useState(0);
  if (black && !there) setThere(true);
  // The page counts the touch before this dialog hears of it (Wall), so the end of the black, not the
  // press, is what the moment begins with; each further press begins it anew.
  useEffect(() => {
    if (black || !there) return;
    const timer = window.setTimeout(() => setThere(false), SHIELD_MS);
    return () => window.clearTimeout(timer);
  }, [black, there, presses]);
  useLayoutEffect(() => {
    if (!there) return;
    // A tile's frame that has the keyboard gives it up, and does not get it back when the black goes:
    // the dialog leaves the page without being closed, which would return the focus (focus-guard.ts).
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (!ref.current?.open) ref.current?.showModal();
  }, [there]);
  if (!there) return null;
  const onPress = () => setPresses((n) => n + 1);
  return (
    <dialog
      ref={ref}
      className="wall-night"
      data-black={black ? '' : undefined}
      tabIndex={-1}
      aria-label={t('The screen is black at night. A touch or a key shows the board for a minute.')}
      onPointerDown={onPress}
      onClick={onPress}
      onKeyDown={(event) => {
        event.preventDefault();
        onPress();
      }}
      onCancel={(event) => event.preventDefault()}
      // Some browsers close a dialog at the second Escape whatever the page says: then the board shows.
      onClose={onTouch}
    />
  );
}
