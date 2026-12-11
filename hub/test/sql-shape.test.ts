// The shape check of a widget's query refuses a function by its name however it is written (plain,
// quoted, schema-qualified, in any case, with comments between name and parenthesis), and refuses
// every built-in function that runs a query given to it as text, `ts_stat` among them.
// hub/test/sql-shape-pg.test.ts runs the same forms on a real PostgreSQL 17, to show that each one is
// a call there.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { QUERY_RUNNING_FUNCTIONS, SIDE_EFFECT_FUNCTION, sqlShapeProblem } from '../src/sql-shape.ts';

/** Every way one function can be named in a call. */
function forms(name: string, args: string): string[] {
  const upper = name.toUpperCase();
  const mixed = name.replace(/(^|_)([a-z])/g, (_m, p: string, c: string) => `${p}${c.toUpperCase()}`);
  return [
    `select ${name}(${args})`,
    `select ${upper}(${args})`,
    `select ${mixed}(${args})`,
    `select "${name}"(${args})`,
    `select pg_catalog.${name}(${args})`,
    `select "pg_catalog"."${name}"(${args})`,
    `select pg_catalog . "${name}" (${args})`,
    `select PG_CATALOG.${upper}(${args})`,
    `select ${name} /* a comment */ (${args})`,
    `select ${name}\n  -- a comment\n  (${args})`,
    `select * from ${name}(${args}) as t`,
    `select x from (select ${name}(${args}) as x) s`,
  ];
}

describe('a function is refused by its name however it is written', () => {
  it('every function that runs a query given as text, in every form, with a sentence that names it', () => {
    const cases: [string, string][] = [
      ['ts_stat', '$1'],
      ['ts_rewrite', "'a'::tsquery, $1"],
      ['query_to_xml', "$1, true, false, ''"],
      ['query_to_xmlschema', "$1, true, false, ''"],
      ['query_to_xml_and_xmlschema', "$1, true, false, ''"],
      ['cursor_to_xml', "'c'::refcursor, 1, true, false, ''"],
      ['cursor_to_xmlschema', "'c'::refcursor, true, false, ''"],
      ['table_to_xml', "$1::regclass, true, false, ''"],
      ['table_to_xmlschema', "$1::regclass, true, false, ''"],
      ['table_to_xml_and_xmlschema', "$1::regclass, true, false, ''"],
      ['schema_to_xml', "$1, true, false, ''"],
      ['schema_to_xmlschema', "$1, true, false, ''"],
      ['schema_to_xml_and_xmlschema', "$1, true, false, ''"],
      ['database_to_xml', "true, false, $1"],
      ['database_to_xmlschema', "true, false, $1"],
      ['database_to_xml_and_xmlschema', "true, false, $1"],
      ['set_config', "'statement_timeout', $1, false"],
      ['pg_read_file', '$1'],
      ['dblink', "'host=x', $1"],
      ['crosstab', '$1'],
      ['connectby', "'t', 'a', 'b', $1, 0"],
      ['xpath_table', "'k', 'd', $1, 'x', 'true'"],
    ];
    for (const [name, args] of cases) {
      expect(QUERY_RUNNING_FUNCTIONS.test(name) || name === 'set_config' || name === 'pg_read_file' || name === 'dblink', name).toBe(true);
      for (const sql of forms(name, args)) {
        const problem = sqlShapeProblem(sql, sql.includes('$1') ? 1 : 0);
        expect(problem, sql).not.toBeNull();
        expect(problem, sql).toContain(`${name}()`);
      }
    }
  });

  it('a name written with Unicode escapes (U&"…") is refused, whatever it spells', () => {
    for (const sql of ['select U&"\\0071uery_to_xml"($1, true, false, \'\')', 'select u&"!0071uery_to_xml" UESCAPE \'!\' ($1, true, false, \'\')', 'select U&"week" from weekly where week = $1']) {
      expect(sqlShapeProblem(sql, 1), sql).toMatch(/U&/);
    }
  });

  it('a quoted name that is a column, a table or a word stays allowed, and so do ordinary functions', () => {
    const accepted = [
      'select "ts_stat", "query_to_xml" from weekly where week = $1',
      'select "update", "insert" from weekly where week = $1',
      'select count(*), max("km"), "Weekly"."km" from "Weekly" where week = $1',
      'select coalesce(sum(km), 0) as km, to_char(week, \'IYYY-IW\') from weekly where week >= $1 group by week',
      "select ts_headline('english', note, plainto_tsquery($1)) from notes",
      "select note from notes where to_tsvector('simple', note) @@ plainto_tsquery($1)",
      "select 'query_to_xml(1)' as text, $1::text",
      'select $tag$ ts_stat($1) $tag$, $1',
    ];
    for (const sql of accepted) expect(sqlShapeProblem(sql, 1), sql).toBeNull();
  });
});

describe('the shape check reads a query as PostgreSQL does', () => {
  // Each of these is one query to PostgreSQL in which ts_stat (or query_to_xml) is a call; a check
  // that took a part of it for a constant, a comment or a name would not look at the call.
  const hidden: [string, string][] = [
    // After a letter that is not ASCII, `$q$` is part of the name ä$q$.
    ['a $tag$ after a letter that is not ASCII', `select ä$q$, (select string_agg(word, ' ') from ts_stat($1)) as w$q$ from (select 1 as "ä$q$") t where $1 is not null`],
    ['a $tag$ after a $ of a name', `select a$$q$, (select string_agg(word, ' ') from ts_stat($1)) as w$q$ from (select 1 as "a$$q$") t where $1 is not null`],
    ['a $tag$ after a digit of a name', `select a1$q$, (select string_agg(word, ' ') from ts_stat($1)) as w$q$ from (select 1 as "a1$q$") t where $1 is not null`],
    // A dollar quote whose tag is not ASCII, or longer than the check looked: PostgreSQL's constant, the check's code.
    ['a dollar quote with a tag that is not ASCII', "select $1::text as p, $ä$'$ä$ as a, (select count(*) from ts_stat($1)) as w -- '"],
    ['a dollar quote with a long tag', `select $1::text as p, $${'t'.repeat(80)}$'$${'t'.repeat(80)}$ as a, (select count(*) from ts_stat($1)) as w -- '`],
    // E'…' only at the start of a token: after a letter of a name, the quote opens an ordinary constant.
    ["an E' after a letter that is not ASCII", "select $1::text, äE'\\', (select count(*) from ts_stat($1)) as w -- '"],
    // The continuation of an E'…' constant on the next line is an E'…' constant too.
    ["the continuation of an E' constant", "select $1::text as p, E'a'\n'\\' , ', (select count(*) from ts_stat($1)) as w -- '"],
    // A comment with -- ends at a carriage return as well.
    ['a -- comment that a carriage return ends', 'select $1::text as p, 1 as a -- a note\r, (select count(*) from ts_stat($1)) as w'],
    // Attribute notation: x.f is f(x) for a function of one argument, no parenthesis after the name.
    ['attribute notation, ($1).ts_stat', 'select ($1).ts_stat'],
    ['attribute notation on a cast', 'select ($1::text).ts_stat'],
    ['attribute notation with a quoted name', 'select ($1)."ts_stat"'],
    ['attribute notation with spaces and a comment', 'select ( $1 ) /* x */ . TS_STAT'],
    ['attribute notation on a parameter', 'select $1.ts_stat'],
    ['attribute notation on a column', 'select (t.q).ts_stat from (select $1::text as q) t'],
    ['attribute notation, query_to_xml', 'select ($1::text).query_to_xml'],
  ];
  for (const [what, sql] of hidden) {
    it(`${what}: refused`, () => {
      expect(sqlShapeProblem(sql, 1), sql).toMatch(/ts_stat\(\)|query_to_xml\(\)/);
    });
  }

  it('the workspace\'s database takes from board_ro the functions the check refuses, by the same patterns', () => {
    // docker/postgres/board.sql revokes by the same pattern; hub/test/sql-shape-pg.test.ts shows it on PostgreSQL 17.
    const boardSql = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docker', 'postgres', 'board.sql'), 'utf8');
    expect(boardSql).toContain(`p.proname::text OPERATOR(pg_catalog.~) '${QUERY_RUNNING_FUNCTIONS.source}'`);
    // And the functions that act on the session or the server, but for what acts on board_ro's own session.
    expect(boardSql).toContain(`p.proname::text OPERATOR(pg_catalog.~) '${SIDE_EFFECT_FUNCTION.source}'`);
  });

  it('a $ after a letter of a name is that name\'s, not a parameter', () => {
    expect(sqlShapeProblem('select ä$1 from t', 1)).toBe('"params" declares $1, but the query does not use it');
    expect(sqlShapeProblem('select a$1, $1 from t', 1)).toBeNull();
  });

  it('what PostgreSQL reads as a constant, a name or a comment stays one, and ordinary queries pass', () => {
    const accepted = [
      // A column of such a name stays allowed when nothing comes before it with a dot.
      'select "ts_stat" from weekly where week = $1',
      'select t.week, t."km" from weekly t where week = $1',
      `select $ä$ ts_stat($1) $ä$, $1`,
      `select $${'t'.repeat(80)}$ ts_stat($1) $${'t'.repeat(80)}$, $1`,
      "select E'it''s \\' ts_stat($1)', $1",
      "select 'a'\n  -- a comment between\n  'ts_stat($1)', $1",
      'select 1 -- ts_stat($1)\n, $1',
      'select 0x1F, 1_000, 1.5e3, .5, $1',
      "select x$y, $1 from (select 1 as x$y) t",
    ];
    for (const sql of accepted) expect(sqlShapeProblem(sql, 1), sql).toBeNull();
  });
});
