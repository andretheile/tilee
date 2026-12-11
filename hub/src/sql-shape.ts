// The shape of a widget's query, checked when the manifest is uploaded.
//
// What really keeps a widget's query from changing anything is the database: the runner runs it as
// the reading role `board_ro`, with a time limit of its own. This check is for the widget's author:
// a query that cannot work as one read is refused at upload with a sentence that says why, so that
// `bin/board check` shows it, instead of failing for every viewer later. It reads the text the way
// PostgreSQL's lexer does (scan.l of PostgreSQL 17): comments, string constants (also E'...', their
// continuation on a later line, and $tag$...$tag$) and quoted names are not code, so a word inside
// them is never taken for a keyword, and a `$1` inside them is no parameter. A name is read whole,
// as PostgreSQL reads it: a letter, `_` or any character from U+0080, then also digits and `$`; so a
// `$` or an `E'` after any character of a name is that name's.
//
// It checks:
// - one statement: no `;` other than one at the very end;
// - it starts as a read: SELECT, WITH, VALUES or TABLE;
// - no word that only a statement that changes something uses (INSERT, UPDATE, DELETE, ... INTO,
//   FOR UPDATE), and no call of a function that acts on the session or the server (set_config,
//   pg_sleep, advisory locks, file and large-object functions, ...), nor of one that runs a query
//   given to it as text (ts_stat, ts_rewrite, query_to_xml and its kin): a word
//   like that has to be written in double quotes when it is a column. A function is known by its
//   name however the call writes it: plain or quoted, in any case, qualified by a schema
//   (`pg_catalog."query_to_xml"(`), with spaces or comments before its parenthesis, and also after a
//   `.` without one (`($1).ts_stat` is `ts_stat($1)`). A name written with Unicode escapes
//   (`U&"…"`) is refused whatever it spells;
// - its parameters: `$1` to `$n` for the n declared kinds, each used, none beyond.
//
// The database is the second guard: docker/postgres/board.sql takes the right to run the
// functions of QUERY_RUNNING_FUNCTIONS from board_ro, and those of SIDE_EFFECT_FUNCTION but for what
// acts on its own session, by the same patterns, so that a query this check reads otherwise than
// PostgreSQL still finds none of them to run.

/** Words that only a statement that changes something, or a second statement, would use. */
const CHANGING_WORDS = new Set([
  'insert',
  'update',
  'delete',
  'merge',
  'upsert',
  'truncate',
  'drop',
  'alter',
  'create',
  'grant',
  'revoke',
  'copy',
  'call',
  'vacuum',
  'analyze',
  'cluster',
  'reindex',
  'refresh',
  'listen',
  'unlisten',
  'notify',
  'prepare',
  'execute',
  'deallocate',
  'discard',
  'lock',
  'into',
  'begin',
  'commit',
  'rollback',
  'savepoint',
  'checkpoint',
  'security',
  'import',
]);

/** Functions that act on the session, the server, files or other connections. */
export const SIDE_EFFECT_FUNCTION = /^(set_config|setval|nextval|pg_sleep|pg_sleep_for|pg_sleep_until|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_notify|pg_switch_wal|pg_promote|pg_read_file|pg_read_binary_file|pg_stat_file|pg_ls_\w+|pg_advisory\w*|pg_try_advisory\w*|pg_create_\w+|pg_drop_\w+|pg_logical_\w+|pg_replication_\w+|pg_backup_\w+|pg_start_backup|pg_stop_backup|pg_export_snapshot|pg_import_\w+|pg_file_\w+|pg_logdir_ls|pg_stat_reset\w*|pg_log_\w+|pg_wal_replay_\w+|lo_\w+|dblink\w*)$/;

/**
 * Functions that run a query they are given as text, or read a table
 * they are given by name, so that a fixed query with a parameter could run any query the reading
 * role may. Built into PostgreSQL 17: ts_stat (its first argument is a query), ts_rewrite (its form
 * with a query), the XML functions query_to_xml, query_to_xmlschema, query_to_xml_and_xmlschema,
 * cursor_to_xml, cursor_to_xmlschema and the table_, schema_ and database_ ones. Of the extensions a
 * workspace could have: crosstab and connectby (tablefunc), xpath_table (xml2), pg_background.
 */
export const QUERY_RUNNING_FUNCTIONS = /^(ts_stat|ts_rewrite|query_to_xml\w*|cursor_to_xml\w*|table_to_xml\w*|schema_to_xml\w*|database_to_xml\w*|crosstab\w*|connectby|xpath_table|pg_background\w*)$/;

const STARTS = new Set(['select', 'with', 'values', 'table']);

/** Where a name may start, and what may continue it (PostgreSQL's ident_start and ident_cont). */
const NAME_START = /[A-Za-z_\u0080-￿]/;
const NAME_CONT = /[A-Za-z0-9_$\u0080-￿]/;
/** PostgreSQL's whitespace (not every space Unicode knows: a no-break space is part of a name there). */
const SPACE = /[ \t\n\r\f\v]/;
/** A number as the lexer takes it: decimal, hexadecimal, octal or binary, with `_`, a fraction and an exponent. */
const NUMBER = /0[xX](?:_?[0-9a-fA-F])+|0[oO](?:_?[0-7])+|0[bB](?:_?[01])+|(?:[0-9](?:_?[0-9])*(?:\.(?:[0-9](?:_?[0-9])*)?)?|\.[0-9](?:_?[0-9])*)(?:[eE][-+]?[0-9](?:_?[0-9])*)?/y;
const PARAM = /\$([0-9]+)/y;
/** A dollar quote's delimiter: its tag is a name without `$` (dolq_start, dolq_cont), as long as it likes. */
const DOLLAR = /\$(?:[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/y;
/**
 * Between two quotes, what makes the second constant the continuation of the first: spaces and
 * `--` comments with at least one line end among them (PostgreSQL's quotecontinue). The constant
 * goes on in the same kind, so an E'…' constant's continuation takes backslash escapes too.
 */
const CONTINUATION = /[ \t\f]*(?:--[^\n\r]*)?[\n\r](?:[ \t\n\r\f\v]|--[^\n\r]*[\n\r])*'/y;

interface Scanned {
  /** The text with comments and constants blanked out, and each quoted name as as many `#`. */
  code: string;
  /** Each quoted name: where it is in `code`, and what it names (its `""` as one `"`). */
  quoted: Map<number, { end: number; name: string }>;
  /** Whether a name is written with Unicode escapes (`U&"…"`). */
  unicodeName: boolean;
  /** The numbers of the `$n` parameters, in the code only. */
  params: Set<number>;
  /** Why the text cannot be read at all (an open comment or constant), or null. */
  problem: string | null;
}

/** Blanks out comments, string constants and quoted names, and finds the parameters in the rest. */
function scan(sql: string): Scanned {
  let code = '';
  const params = new Set<number>();
  const quoted = new Map<number, { end: number; name: string }>();
  let unicodeName = false;
  let i = 0;
  const n = sql.length;
  const blank = (from: number, to: number) => {
    code += ' '.repeat(Math.max(0, to - from));
  };
  const failed = (problem: string): Scanned => ({ code, params, quoted, unicodeName, problem });
  /** A string constant whose opening quote is at `at`; where it ends (after its last quote, and after its continuations), or -1. */
  const constantEnd = (at: number, escapes: boolean): number => {
    let j = at + 1;
    for (;;) {
      if (j >= n) return -1;
      const c = sql[j]!;
      if (escapes && c === '\\') {
        j += 2;
        continue;
      }
      if (c === "'") {
        if (sql[j + 1] === "'") {
          j += 2;
          continue;
        }
        j++;
        CONTINUATION.lastIndex = j;
        if (CONTINUATION.test(sql)) {
          j = CONTINUATION.lastIndex;
          continue;
        }
        return j;
      }
      j++;
    }
  };
  while (i < n) {
    const ch = sql[i]!;
    const next = sql[i + 1] ?? '';
    // -- a comment to the end of the line, which a carriage return ends as well
    if (ch === '-' && next === '-') {
      let stop = i + 2;
      while (stop < n && sql[stop] !== '\n' && sql[stop] !== '\r') stop++;
      blank(i, stop);
      i = stop;
      continue;
    }
    // /* a comment */, which nests in Postgres
    if (ch === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql[j] === '/' && sql[j + 1] === '*') {
          depth++;
          j += 2;
        } else if (sql[j] === '*' && sql[j + 1] === '/') {
          depth--;
          j += 2;
        } else j++;
      }
      if (depth > 0) return failed('a /* comment */ is not closed');
      blank(i, j);
      i = j;
      continue;
    }
    // 'a string', with '' inside; also the constant of B'…', X'…', N'…' and U&'…', whose letters
    // are read as a name just before
    if (ch === "'") {
      const end = constantEnd(i, false);
      if (end === -1) return failed('a string constant is not closed');
      blank(i, end);
      i = end;
      continue;
    }
    // "a quoted name"
    if (ch === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= n) return failed('a quoted name is not closed');
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      // A quoted name stays a name: it cannot be a keyword, so it is blanked like a constant (as
      // `#`, which no name holds); what it names is kept, so that a call of a function is known
      // however its name is written.
      quoted.set(code.length, { end: code.length + (j - i), name: sql.slice(i + 1, j - 1).replace(/""/g, '"') });
      code += '#'.repeat(j - i);
      i = j;
      continue;
    }
    // Here a token starts: a `$` or an `E'` inside a name never gets this far.
    if (ch === '$') {
      // $1: a parameter
      PARAM.lastIndex = i;
      const number = PARAM.exec(sql);
      if (number) {
        params.add(Number(number[1]));
        code += ' '.repeat(number[0].length);
        i += number[0].length;
        continue;
      }
      // $tag$ a dollar-quoted constant $tag$
      DOLLAR.lastIndex = i;
      const tag = DOLLAR.exec(sql);
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        if (end === -1) return failed(`a ${tag[0].length > 40 ? '$…$' : tag[0]} constant is not closed`);
        blank(i, end + tag[0].length);
        i = end + tag[0].length;
        continue;
      }
      code += ch;
      i++;
      continue;
    }
    if (NAME_START.test(ch)) {
      // E'…' takes backslash escapes, also in its continuations.
      if ((ch === 'e' || ch === 'E') && next === "'") {
        const end = constantEnd(i + 1, true);
        if (end === -1) return failed('a string constant is not closed');
        blank(i, end);
        i = end;
        continue;
      }
      // U&"…": a name written with Unicode escapes.
      if ((ch === 'u' || ch === 'U') && next === '&' && sql[i + 2] === '"') {
        unicodeName = true;
        code += sql.slice(i, i + 2);
        i += 2;
        continue;
      }
      // A name, whole: with its digits, its `$` and every character from U+0080.
      let j = i + 1;
      while (j < n && NAME_CONT.test(sql[j]!)) j++;
      code += sql.slice(i, j);
      i = j;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      NUMBER.lastIndex = i;
      const number = NUMBER.exec(sql);
      if (number) {
        code += number[0];
        i += number[0].length;
        continue;
      }
    }
    code += ch;
    i++;
  }
  return { code, params, quoted, unicodeName, problem: null };
}

/**
 * Every function the code may call, lower-case: each name (plain, or quoted by what it names) that a
 * parenthesis follows (`a.b.c (` calls `c`), or that follows a `.` (`($1).ts_stat` is `ts_stat($1)`).
 * A plain name is folded as PostgreSQL folds it (A to Z only); a quoted one is
 * compared in lower case too, which refuses more than PostgreSQL would call. Spaces and blanked
 * comments may stand between a name and its dot or parenthesis.
 */
function calledNames(scanned: Scanned): string[] {
  const { code, quoted } = scanned;
  const names: string[] = [];
  const n = code.length;
  const before = (at: number): string => {
    let k = at - 1;
    while (k >= 0 && SPACE.test(code[k]!)) k--;
    return k >= 0 ? code[k]! : '';
  };
  const after = (at: number): string => {
    let k = at;
    while (k < n && SPACE.test(code[k]!)) k++;
    return k < n ? code[k]! : '';
  };
  let i = 0;
  while (i < n) {
    let name: string | null = null;
    let end = i + 1;
    const q = quoted.get(i);
    if (q) {
      name = q.name.toLowerCase();
      end = q.end;
    } else if (NAME_START.test(code[i]!) && (i === 0 || !NAME_CONT.test(code[i - 1]!))) {
      end = i + 1;
      while (end < n && NAME_CONT.test(code[end]!)) end++;
      name = code.slice(i, end).replace(/[A-Z]+/g, (upper) => upper.toLowerCase());
    }
    if (name !== null && (after(end) === '(' || before(i) === '.')) names.push(name);
    i = end;
  }
  return names;
}

/**
 * Why `sql` cannot be one of a widget's queries with `count` declared parameters, as one sentence;
 * null when it can.
 */
export function sqlShapeProblem(sql: string, count: number): string | null {
  const scanned = scan(sql);
  if (scanned.problem) return `${scanned.problem}`;
  let code = scanned.code.trim();
  if (code.endsWith(';')) code = code.slice(0, -1).trimEnd();
  if (!code) return 'it is empty';
  if (code.includes(';')) return 'it holds more than one statement; a query is one statement';
  const words = code.toLowerCase().match(/[a-z_][a-z0-9_$]*/g) ?? [];
  if (!STARTS.has(words[0] ?? '')) return 'it must start with SELECT or WITH: a widget\'s query only reads';
  const changing = words.find((word) => CHANGING_WORDS.has(word));
  if (changing) {
    return `it uses ${changing.toUpperCase()}, which only a statement that changes something uses; a widget's query only reads (write a column of that name in double quotes)`;
  }
  if (/\bfor\s+(no\s+key\s+)?(update|share|key\s+share)\b/i.test(code)) return 'it locks rows (FOR UPDATE or FOR SHARE); a widget\'s query only reads';
  if (scanned.unicodeName) return 'it writes a name with Unicode escapes (U&"…"); write the name as it is';
  for (const name of calledNames(scanned)) {
    if (SIDE_EFFECT_FUNCTION.test(name)) return `it calls ${name}(), which acts on the database server rather than reading data`;
    if (QUERY_RUNNING_FUNCTIONS.test(name)) return `it calls ${name}(), which runs a query it is given; a widget's query is the one statement it is`;
  }
  for (const number of scanned.params) {
    if (number < 1 || number > count) {
      return count === 0
        ? `it uses $${number}, but "params" declares no parameters`
        : `it uses $${number}, but "params" declares ${count} parameter${count === 1 ? '' : 's'} ($1 to $${count})`;
    }
  }
  for (let k = 1; k <= count; k++) {
    if (!scanned.params.has(k)) return `"params" declares $${k}, but the query does not use it`;
  }
  return null;
}
