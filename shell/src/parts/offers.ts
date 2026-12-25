// A place in one area that others fill: the area that has the place says what goes there and draws what is offered;
// the page puts the two together (page/), before anything is drawn. Neither of the two areas knows the other.

export interface Offers<T> {
  add(offer: T): void;
  /** Everything offered, in the order it was. */
  all(): readonly T[];
}

export function offers<T>(): Offers<T> {
  const made: T[] = [];
  return { add: (offer) => void made.push(offer), all: () => made };
}
