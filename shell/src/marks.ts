// A mark for what this browser keeps of an account: a hash, so that the storage names nobody. The
// first chat's mark (client.ts), the tiles' collapse (collapse.ts), the set-up cards (tile-setup.ts),
// the First steps card (first-steps.ts) and the notice that an update put a project's settings back
// (ProjectSettings.tsx) use it. It imports nothing, so that the browser tests can use it too.

/** A 53-bit hash of a text (cyrb53), as 14 hexadecimal digits: enough to tell accounts apart, and not to name one. */
export function accountMark(id: string): string {
  let h1 = 0xdeadbeef ^ 0x5a;
  let h2 = 0x41c6ce57 ^ 0x5a;
  const text = `board-first-chat:${id}`;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
