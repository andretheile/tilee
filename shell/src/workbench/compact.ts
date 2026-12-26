import { useLayoutEffect, useRef, useState } from 'react';
import { bodyRoom } from '../tile/index.ts';

/** Below this the body of a tile is too small for a card: one line is there, and the card opens in a dialog. */
const WIDTH = 260;
const HEIGHT = 190;

/** Whether it is; `ref` is the card's or the line's. */
export function useCompact() {
  const ref = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current?.parentElement;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setCompact(element.clientWidth < WIDTH || bodyRoom(element) < HEIGHT);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, compact };
}
