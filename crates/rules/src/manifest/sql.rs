//! Whether a tile's query is one that only reads, told from its text.
//!
//! What keeps a query from changing anything is the database, where it runs as a role that may only read
//! (`docker/postgres/board.sql`, which takes the same functions away from it). This is for the tile's author: a query that
//! cannot work is refused where it is written, with a sentence that says why, and not for every viewer later. So the text
//! is read as PostgreSQL reads it (scan.l of PostgreSQL 17): what stands in a comment, a constant or a quoted name is no
//! keyword and no parameter.

use std::sync::LazyLock;

use regex::Regex;

use crate::json;
use crate::text::units;

/// Words that only a statement which changes something uses, or a second statement.
const CHANGES: [&str; 34] = [
    "insert",
    "update",
    "delete",
    "merge",
    "upsert",
    "truncate",
    "drop",
    "alter",
    "create",
    "grant",
    "revoke",
    "copy",
    "call",
    "vacuum",
    "analyze",
    "cluster",
    "reindex",
    "refresh",
    "listen",
    "unlisten",
    "notify",
    "prepare",
    "execute",
    "deallocate",
    "discard",
    "lock",
    "into",
    "begin",
    "commit",
    "rollback",
    "savepoint",
    "checkpoint",
    "security",
    "import",
];
const READS: [&str; 4] = ["select", "with", "values", "table"];

/// Functions that act on the session, the server, its files or other connections.
static ACTS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^(?-u)(set_config|setval|nextval|pg_sleep|pg_sleep_for|pg_sleep_until|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_notify|pg_switch_wal|",
        r"pg_promote|pg_read_file|pg_read_binary_file|pg_stat_file|pg_ls_\w+|pg_advisory\w*|pg_try_advisory\w*|pg_create_\w+|pg_drop_\w+|pg_logical_\w+|pg_replication_\w+|pg_backup_\w+|",
        r"pg_start_backup|pg_stop_backup|pg_export_snapshot|pg_import_\w+|pg_file_\w+|pg_logdir_ls|pg_stat_reset\w*|pg_log_\w+|pg_wal_replay_\w+|lo_\w+|dblink\w*)$",
    ))
    .unwrap()
});

/// Functions that run a query they are given as a text, or read a table they are given by its name: with a parameter, a
/// fixed query could run any other through them.
static RUNS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?-u)(ts_stat|ts_rewrite|query_to_xml\w*|cursor_to_xml\w*|table_to_xml\w*|schema_to_xml\w*|database_to_xml\w*|crosstab\w*|connectby|xpath_table|pg_background\w*)$",
    )
    .unwrap()
});

/// A number: decimal, hexadecimal, octal or binary, with `_`, a fraction and an exponent.
static NUMBER: LazyLock<Regex> = LazyLock::new(|| {
    let digits = "[0-9](?:_?[0-9])*";
    let radix = "0[xX](?:_?[0-9a-fA-F])+|0[oO](?:_?[0-7])+|0[bB](?:_?[01])+";
    Regex::new(&format!(r"^(?:{radix}|(?:{digits}(?:\.(?:{digits})?)?|\.{digits})(?:[eE][-+]?{digits})?)")).unwrap()
});

/// What a query is made of, without the comments.
#[derive(Debug, PartialEq)]
enum Token {
    /// A name or a keyword, in small letters.
    Word(String),
    /// A name in quotation marks, in small letters too: what is refused then is more than PostgreSQL would call.
    Quoted(String),
    /// What is before a quoted name written with Unicode escapes: `U&"…"`.
    Escaped,
    /// The number of `$1`.
    Parameter(f64),
    /// A text or a number, whatever it is.
    Constant,
    Sign(char),
}

/// Why a text cannot be a tile's query with so many parameters.
pub(super) fn fault(sql: &str, parameters: usize) -> Option<String> {
    check(sql, parameters).err()
}

fn check(sql: &str, parameters: usize) -> Result<(), String> {
    let mut tokens = tokens(sql)?;
    tokens.pop_if(|last| *last == Token::Sign(';'));
    if tokens.is_empty() {
        return Err("it is empty".into());
    }
    if tokens.contains(&Token::Sign(';')) {
        return Err("it holds more than one statement; a query is one statement".into());
    }
    // A query may begin with parentheses.
    if !matches!(tokens.iter().find(|token| !matches!(token, Token::Sign(_))), Some(Token::Word(word)) if READS.contains(&word.as_str())) {
        return Err("it must start with SELECT or WITH: a widget's query only reads".into());
    }
    // One for each token, empty for one that is no word.
    let words: Vec<_> = tokens.iter().map(|token| if let Token::Word(word) = token { word } else { "" }).collect();
    if let Some(word) = words.iter().find(|word| CHANGES.contains(word)) {
        let word = word.to_uppercase();
        return Err(format!("it uses {word}, which only a statement that changes something uses; a widget's query only reads (write a column of that name in double quotes)"));
    }
    if words.windows(2).any(|pair| pair == ["for", "share"]) || words.windows(3).any(|three| three == ["for", "key", "share"]) {
        return Err("it locks rows (FOR UPDATE or FOR SHARE); a widget's query only reads".into());
    }
    if tokens.contains(&Token::Escaped) {
        return Err("it writes a name with Unicode escapes (U&\"…\"); write the name as it is".into());
    }
    for (at, token) in tokens.iter().enumerate() {
        let (Token::Word(name) | Token::Quoted(name)) = token else { continue };
        // `a.b.c(` calls c, and `($1).ts_stat` is `ts_stat($1)`.
        let called = tokens.get(at + 1) == Some(&Token::Sign('(')) || at > 0 && tokens[at - 1] == Token::Sign('.');
        if !called {
            continue;
        }
        if ACTS.is_match(name) {
            return Err(format!("it calls {name}(), which acts on the database server rather than reading data"));
        }
        if RUNS.is_match(name) {
            return Err(format!("it calls {name}(), which runs a query it is given; a widget's query is the one statement it is"));
        }
    }
    let declared = match parameters {
        0 => "no parameters".into(),
        1 => "1 parameter ($1 to $1)".into(),
        _ => format!("{parameters} parameters ($1 to ${parameters})"),
    };
    let numbers = 1.0..=parameters as f64;
    for token in &tokens {
        if let Token::Parameter(number) = token
            && !numbers.contains(number)
        {
            return Err(format!("it uses ${}, but \"params\" declares {declared}", json::number(*number)));
        }
    }
    match (1..=parameters).find(|number| !tokens.contains(&Token::Parameter(*number as f64))) {
        Some(number) => Err(format!("\"params\" declares ${number}, but the query does not use it")),
        None => Ok(()),
    }
}

fn tokens(sql: &str) -> Result<Vec<Token>, String> {
    let mut found = Vec::new();
    let mut rest = sql;
    while let Some(first) = rest.chars().next() {
        let constant = |text: &str, escapes: bool| constant(text, escapes).ok_or("a string constant is not closed");
        let (token, length) = match first {
            ' ' | '\t' | '\n' | '\r' | '\x0c' | '\x0b' => (None, 1),
            '-' if rest.starts_with("--") => (None, line(rest)),
            '/' if rest.starts_with("/*") => (None, comment(rest).ok_or("a /* comment */ is not closed")?),
            '\'' => (Some(Token::Constant), constant(rest, false)?),
            'u' | 'U' if rest[1..].starts_with("&\"") => (Some(Token::Escaped), 2),
            'e' | 'E' if rest[1..].starts_with('\'') => (Some(Token::Constant), 1 + constant(&rest[1..], true)?),
            '"' => {
                let length = 1 + closed(&rest[1..], '"', false).ok_or("a quoted name is not closed")?;
                (Some(Token::Quoted(rest[1..length - 1].replace("\"\"", "\"").to_lowercase())), length)
            }
            '$' => match rest[1..].bytes().take_while(u8::is_ascii_digit).count() {
                0 => dollar(rest)?.map_or((Some(Token::Sign('$')), 1), |length| (Some(Token::Constant), length)),
                digits => (Some(Token::Parameter(rest[1..=digits].parse().unwrap_or(f64::INFINITY))), 1 + digits),
            },
            _ if begins_name(first) => {
                let length = rest.find(|c| !in_name(c)).unwrap_or(rest.len());
                (Some(Token::Word(rest[..length].to_ascii_lowercase())), length)
            }
            _ => match NUMBER.find(rest) {
                Some(number) => (Some(Token::Constant), number.end()),
                None => (Some(Token::Sign(first)), 1),
            },
        };
        found.extend(token);
        rest = &rest[length..];
    }
    Ok(found)
}

/// PostgreSQL takes every character from U+0080 on for a letter, a no-break space too.
fn begins_name(c: char) -> bool {
    c.is_ascii_alphabetic() || c == '_' || !c.is_ascii()
}

fn in_name(c: char) -> bool {
    begins_name(c) || c.is_ascii_digit() || c == '$'
}

/// How long the comment `--` is; a carriage return ends its line as well.
fn line(text: &str) -> usize {
    text.find(['\n', '\r']).unwrap_or(text.len())
}

/// How long the comment `/* */` is, in which others may stand.
fn comment(text: &str) -> Option<usize> {
    let mut depth = 0;
    let mut at = 0;
    loop {
        let rest = &text.as_bytes()[at..];
        (depth, at) = match rest {
            [b'/', b'*', ..] => (depth + 1, at + 2),
            [b'*', b'/', ..] => (depth - 1, at + 2),
            [_, ..] => (depth, at + 1),
            [] => return None,
        };
        if depth == 0 {
            return Some(at);
        }
    }
}

/// Where what stands before `text` is closed by `mark`, which is written twice inside; with `escapes`, a backslash takes
/// the character after it with it.
fn closed(text: &str, mark: char, escapes: bool) -> Option<usize> {
    let mut chars = text.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        if escapes && c == '\\' {
            chars.next()?;
        } else if c == mark && chars.next_if(|(_, next)| *next == mark).is_none() {
            return Some(at + 1);
        }
    }
    None
}

/// How long a constant `'…'` is. It goes on in another one when only spaces and comments with an end of a line among them
/// are in between.
fn constant(text: &str, escapes: bool) -> Option<usize> {
    let mut end = 0;
    loop {
        end += 1 + closed(&text[end + 1..], '\'', escapes)?;
        let mut next = end;
        let mut lines = false;
        loop {
            let rest = &text[next..];
            next += match rest.chars().next() {
                Some('\'') if lines => break,
                Some('\n' | '\r') => {
                    lines = true;
                    1
                }
                Some(' ' | '\t' | '\x0c') => 1,
                Some('\x0b') if lines => 1,
                Some('-') if rest.starts_with("--") => line(rest),
                _ => return Some(end),
            };
        }
        end = next;
    }
}

/// How long the constant `$tag$…$tag$` is; `None` when the `$` begins none.
fn dollar(text: &str) -> Result<Option<usize>, String> {
    let name = text[1..].find(|c| c == '$' || !in_name(c)).unwrap_or(text.len() - 1);
    let tag = &text[..text.len().min(name + 2)];
    if !tag[1..].ends_with('$') {
        return Ok(None);
    }
    let inside = &text[tag.len()..];
    let end = inside.find(tag).ok_or_else(|| format!("a {} constant is not closed", if units(tag) > 40 { "$…$" } else { tag }))?;
    Ok(Some(tag.len() + end + tag.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every way in which one function can be called.
    fn calls(name: &str, given: &str) -> [String; 12] {
        let upper = name.to_uppercase();
        [
            format!("select {name}({given})"),
            format!("select {upper}({given})"),
            format!("select \"{name}\"({given})"),
            format!("select pg_catalog.{name}({given})"),
            format!("select \"pg_catalog\".\"{name}\"({given})"),
            format!("select pg_catalog . \"{name}\" ({given})"),
            format!("select PG_CATALOG.{upper}({given})"),
            format!("select {name} /* a comment */ ({given})"),
            format!("select {name}\n  -- a comment\n  ({given})"),
            format!("select * from {name}({given}) as t"),
            format!("select x from (select {name}({given}) as x) s"),
            format!("select ({given}).{name}"),
        ]
    }

    #[test]
    fn a_workspaces_database_takes_the_same_functions_from_the_role_that_asks_for_viewers() {
        let revokes = include_str!("../../../../docker/postgres/board.sql");
        for refused in [&RUNS, &ACTS] {
            let pattern = refused.as_str().replace("(?-u)", "");
            assert!(revokes.contains(&format!("p.proname::text OPERATOR(pg_catalog.~) '{pattern}'")), "{pattern}");
        }
    }

    #[test]
    fn a_function_that_does_more_than_read_is_refused_however_it_is_written() {
        let names = [
            "ts_stat",
            "ts_rewrite",
            "query_to_xml",
            "query_to_xmlschema",
            "query_to_xml_and_xmlschema",
            "cursor_to_xml",
            "table_to_xmlschema",
            "schema_to_xml",
            "database_to_xml_and_xmlschema",
            "crosstab",
            "connectby",
            "xpath_table",
            "set_config",
            "pg_read_file",
            "pg_sleep",
            "pg_ls_dir",
            "pg_advisory_lock",
            "lo_import",
            "dblink",
            "dblink_exec",
        ];
        for name in names {
            for sql in calls(name, "$1") {
                let fault = fault(&sql, 1).unwrap_or_default();
                assert!(fault.contains(&format!("it calls {name}(), which ")), "{sql}: {fault}");
            }
        }
        let database = include_str!("../../../../docker/postgres/board.sql");
        for functions in [&ACTS, &RUNS] {
            // The database takes the same functions away, so that a query has to pass both.
            assert!(database.contains(&format!("p.proname::text OPERATOR(pg_catalog.~) '{}'", functions.as_str().replace("(?-u)", ""))), "{}", functions.as_str());
        }
    }

    #[test]
    fn a_call_cannot_be_hidden_in_what_looks_like_a_constant() {
        let long = "t".repeat(80);
        let hidden = [
            // After a letter, `$q$` belongs to the name.
            r#"select ä$q$, (select string_agg(word, ' ') from ts_stat($1)) as w$q$ from (select 1 as "ä$q$") t"#,
            r#"select a$$q$, (select string_agg(word, ' ') from ts_stat($1)) as w$q$ from (select 1 as "a$$q$") t"#,
            r#"select a1$q$, (select string_agg(word, ' ') from ts_stat($1)) as w$q$ from (select 1 as "a1$q$") t"#,
            "select $ä$'$ä$ as a, (select count(*) from ts_stat($1)) as w -- '",
            &format!("select ${long}$'${long}$ as a, (select count(*) from ts_stat($1)) as w -- '"),
            "select äE'\\', (select count(*) from ts_stat($1)) as w -- '",
            // A constant that goes on in the next line is of the same kind.
            "select E'a'\n'\\' , ', (select count(*) from ts_stat($1)) as w -- '",
            "select 1 as a -- a note\r, (select count(*) from ts_stat($1)) as w",
            "select ($1::text).ts_stat",
            "select ( $1 ) /* x */ . TS_STAT",
            "select $1.ts_stat",
            "select (t.q).ts_stat from (select $1::text as q) t",
        ];
        for sql in hidden {
            assert!(fault(sql, 1).unwrap_or_default().starts_with("it calls ts_stat()"), "{sql}");
        }
        for sql in [r#"select U&"\0071uery_to_xml"($1)"#, r#"select u&"!0071uery_to_xml" UESCAPE '!' ($1)"#] {
            assert!(fault(sql, 1).unwrap().contains("U&"), "{sql}");
        }
    }

    #[test]
    fn a_query_that_reads_is_one() {
        let long = "t".repeat(80);
        let queries = [
            r#"select "ts_stat", "query_to_xml", "update" from weekly where week = $1"#,
            r#"select count(*), max("km"), "Weekly"."km" from "Weekly" where week = $1"#,
            "select coalesce(sum(km), 0) as km, to_char(week, 'IYYY-IW') from weekly where week >= $1 group by week",
            "select ts_headline('english', note, plainto_tsquery($1)) from notes",
            "(select 1) union all (select $1);",
            "WITH a AS (values ($1)) TABLE a -- all of it",
            "select $ä$ ts_stat($1) $ä$, $1",
            &format!("select ${long}$ ts_stat($1) ${long}$, $1"),
            "select E'it''s \\' ts_stat($1)', $1",
            "select 'a'\n  -- a comment between\n  'ts_stat($1)', $1",
            "select 1 /* insert /* into */ ; */, $1",
            "select 0x1F, 1_000, 1.5e3, .5, $1",
            "select a$1, einfügen, updateä, $1 from t",
        ];
        for sql in queries {
            assert_eq!(fault(sql, 1), None, "{sql}");
        }
    }

    #[test]
    fn a_query_that_is_refused_says_why() {
        let refused = [
            (" -- nothing\n;", 0, "it is empty"),
            ("explain select 1", 0, "it must start with SELECT or WITH: a widget's query only reads"),
            ("'select' select 1", 0, "it must start with SELECT or WITH: a widget's query only reads"),
            ("select 1; select 2", 0, "it holds more than one statement; a query is one statement"),
            ("select 1; 'x'", 0, "it holds more than one statement; a query is one statement"),
            (
                "with a as (delete from t returning 1) select 1",
                0,
                "it uses DELETE, which only a statement that changes something uses; a widget's query only reads (write a column of that name in double quotes)",
            ),
            ("select * from t for key share", 0, "it locks rows (FOR UPDATE or FOR SHARE); a widget's query only reads"),
            ("select 'a", 0, "a string constant is not closed"),
            ("select \"a", 0, "a quoted name is not closed"),
            ("select /* a /* b */", 0, "a /* comment */ is not closed"),
            ("select $a$ x", 0, "a $a$ constant is not closed"),
            ("select $1", 0, "it uses $1, but \"params\" declares no parameters"),
            ("select $1, $3", 2, "it uses $3, but \"params\" declares 2 parameters ($1 to $2)"),
            ("select $1, $0", 1, "it uses $0, but \"params\" declares 1 parameter ($1 to $1)"),
            ("select ä$1 from t", 1, "\"params\" declares $1, but the query does not use it"),
        ];
        for (sql, parameters, why) in refused {
            assert_eq!(fault(sql, parameters).as_deref(), Some(why), "{sql}");
        }
    }
}
