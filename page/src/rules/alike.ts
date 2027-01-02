// Whether two values hold the same, one level deep: whatever shows one of them need not be drawn again for the other.

const isPlain = (it: unknown): it is Record<string, unknown> => typeof it === 'object' && it !== null && Object.getPrototypeOf(it) === Object.prototype;

export function alike(one: unknown, other: unknown): boolean {
  if (Object.is(one, other)) return true;
  if (Array.isArray(one) && Array.isArray(other)) return one.length === other.length && one.every((it, i) => Object.is(it, other[i]));
  if (!isPlain(one) || !isPlain(other)) return false;
  const keys = Object.keys(one);
  return keys.length === Object.keys(other).length && keys.every((key) => key in other && Object.is(one[key], other[key]));
}
