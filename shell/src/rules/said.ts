// What the hub and the runner say to a person: a code with its values, beside the English text.

/**
 * A sentence the hub or the runner says to a person, as a stable code and its named values, sent
 * beside its English text: a field `x` that holds such a text has a sibling `xSaid`. The page shows
 * its own sentence for the code in its language (shell/src/i18n/said.ts), and the English text for
 * a code it does not know. A value is a name, a number, free text that no code covers (a vendor's
 * error, a script's output), or a sentence of this kind itself; never a piece of an English
 * sentence. The English templates are crates/rules/src/said/hub.rs's and crates/runner/src/said.rs's.
 */
export interface Said {
  code: string;
  values?: Record<string, SaidValue>;
}

type SaidValue = string | number | Said;

/** A code: lower-case words of letters, digits and `_`, joined by dots, such as `chat.auth`. */
export const SAID_CODE_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/;
const SAID_CODE_MAX = 100;
const SAID_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9]{0,39}$/;
const SAID_VALUES_MAX = 20;
const SAID_TEXT_MAX = 2000;
const SAID_DEPTH_MAX = 3;
/** In the whole sentence, its sentences inside it included: so many values, so many characters of text. */
const SAID_ALL_VALUES_MAX = 60;
const SAID_ALL_TEXT_MAX = 8000;

/**
 * A name every object has (`constructor`, `toString`, `hasOwnProperty`, ...): never a code or the
 * name of a value, so that no lookup of a said in a table can find what an object inherits.
 */
function inherited(name: string): boolean {
  return Object.hasOwn(Object.prototype, name);
}

/**
 * `value` as a Said, checked: a code, at most 20 values with plain names, a text of at most 2,000
 * characters or a finite number each, sentences in it at most 3 deep, and in all at most 60 values
 * and 8,000 characters of text. A code or a name that every object has (`constructor`) is refused.
 * Null for anything else, so that a sentence the hub cannot vouch for is shown by its English text
 * alone. A runner's said is untrusted: its token can be in an agent's hands.
 */
export function saidOf(value: unknown): Said | null {
  return checkedSaid(value, 0, { values: 0, text: 0 });
}

function checkedSaid(value: unknown, depth: number, used: { values: number; text: number }): Said | null {
  if (depth > SAID_DEPTH_MAX || !value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { code, values } = value as { code?: unknown; values?: unknown };
  if (typeof code !== 'string' || code.length > SAID_CODE_MAX || !SAID_CODE_PATTERN.test(code) || inherited(code)) return null;
  if (values === undefined) return { code };
  if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
  const entries = Object.entries(values as Record<string, unknown>);
  if (entries.length > SAID_VALUES_MAX) return null;
  const out: Record<string, SaidValue> = {};
  for (const [name, v] of entries) {
    if (!SAID_NAME_PATTERN.test(name) || inherited(name)) return null;
    if (++used.values > SAID_ALL_VALUES_MAX) return null;
    if (typeof v === 'string') {
      used.text += v.length;
      if (v.length > SAID_TEXT_MAX || used.text > SAID_ALL_TEXT_MAX) return null;
      out[name] = v;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return null;
      out[name] = v;
    } else {
      const inner = checkedSaid(v, depth + 1, used);
      if (!inner) return null;
      out[name] = inner;
    }
  }
  return entries.length > 0 ? { code, values: out } : { code };
}
