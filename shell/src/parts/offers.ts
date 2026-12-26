// A place in one area that others fill: the area that has the place says what goes there and draws what is offered;
// the page puts the two together (page/), before anything is drawn. Neither of the two areas knows the other.

import { createElement, type ComponentType, type FunctionComponent } from 'react';

export interface Offers<T> {
  add(offer: T): void;
  /** Everything offered, in the order it was. */
  all(): readonly T[];
}

export function offers<T>(): Offers<T> {
  const made: T[] = [];
  return { add: (offer) => void made.push(offer), all: () => made };
}

/** The same for one thing alone, drawn where it stands: `fill` says what goes there, and until then there is nothing. */
export function place<Props extends object>(): FunctionComponent<Props> & { fill: (content: ComponentType<Props>) => void } {
  let filled: ComponentType<Props> | null = null;
  const Place = (props: Props) => filled && createElement(filled, props);
  return Object.assign(Place, { fill: (content: ComponentType<Props>) => void (filled = content) });
}

/** The same for what one area does for another: whoever needs it asks for it here, by its name; `fill` says how it is done. */
export function doneElsewhere<Does extends object>(): Does & { fill: (does: Does) => void } {
  const all = {} as Does;
  return Object.assign(all, { fill: (does: Does) => void Object.assign(all, does) });
}
