// A mark for what this browser keeps of an account: a hash, so that the storage names nobody. The
// first chat's mark (client.ts), the folded tiles (collapse.ts), the shared tiles seen
// (shared-seen.ts) and the First steps card (first-steps.ts) use it. It imports nothing, so that the
// browser tests can use it too.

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

/** A set of marks kept in this browser for an account. */
export interface KeptMarks {
  /** The storage's key for the account: `<key>:<the account's mark>`. */
  storageKey(account: string): string;
  /** The kept marks; none without storage or with a broken entry. */
  read(account: string): Set<string>;
  /** Keeps the marks as a sorted JSON list; with none, the entry goes. */
  write(account: string, marks: readonly string[]): void;
}

/** The set of marks kept under `key`, per account. */
export function keptMarks(key: string): KeptMarks {
  const storageKey = (account: string): string => `${key}:${accountMark(account)}`;
  return {
    storageKey,
    read(account) {
      try {
        const raw = window.localStorage.getItem(storageKey(account));
        if (raw !== null) {
          const list: unknown = JSON.parse(raw);
          if (Array.isArray(list)) return new Set(list.filter((mark): mark is string => typeof mark === 'string'));
        }
      } catch {
        /* no storage, or a broken entry: nothing is kept */
      }
      return new Set();
    },
    write(account, marks) {
      try {
        if (marks.length === 0) window.localStorage.removeItem(storageKey(account));
        else window.localStorage.setItem(storageKey(account), JSON.stringify([...marks].sort()));
      } catch {
        /* ignore storage errors */
      }
    },
  };
}
