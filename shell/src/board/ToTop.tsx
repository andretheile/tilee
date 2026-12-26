import { useEffect, useState, type RefObject } from 'react';
import { ToTopIcon } from '../components/icons.tsx';
import { t } from '../i18n/index.ts';
import { still } from '../lite.ts';

/**
 * "Back to the top", in the lower right corner, at every width. It shows once the top bar is out of
 * sight; where the bar stays in view (a wide screen, use-pinned-bar.ts and styles.css), once the page has
 * scrolled a screen's height. It brings the page to the top, at once where the person asked for less
 * motion, and the keyboard's focus to the bar's first thing, so that it is not lost with the button.
 */
export function ToTop({ bar }: { bar: RefObject<HTMLElement | null> }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      const el = bar.current;
      if (!el) return;
      const pinned = getComputedStyle(el).position === 'sticky';
      setShown(pinned ? window.scrollY > window.innerHeight : el.getBoundingClientRect().bottom < 0);
    };
    const onChange = () => {
      if (!frame) frame = window.requestAnimationFrame(look);
    };
    look();
    window.addEventListener('scroll', onChange, { passive: true });
    window.addEventListener('resize', onChange);
    return () => {
      window.removeEventListener('scroll', onChange);
      window.removeEventListener('resize', onChange);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [bar]);
  const toTop = () => {
    window.scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' });
    bar.current?.querySelector<HTMLElement>('h1[tabindex], a[href], button')?.focus({ preventScroll: true });
  };
  return (
    <button type="button" className="to-top" data-floats="" data-shown={shown ? '' : undefined} aria-label={t('Back to the top')} title={t('Back to the top')} onClick={toTop}>
      <ToTopIcon size={16} />
    </button>
  );
}
