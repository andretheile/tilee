//! The queries of a tile: what it may ask the workspace's database, by name and never with SQL of its own.

use indexmap::IndexMap;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};

use super::scripts::is_name;
use super::{Reading, sql};
use crate::checked::words;
use crate::{clock, json};
use crate::text::{first_units, trim, units};

const QUERIES_MAX: usize = 20;
const PARAMETERS_MAX: usize = 10;
const SQL_MAX: usize = 8000;

/// One statement that reads.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "WidgetQuery")]
pub struct Query {
    pub sql: String,
    /// The kinds of its `$1`, `$2`, and so on.
    #[serde(rename = "params")]
    pub parameters: Vec<Parameter>,
}

words! {
    /// What a parameter of a query is, or a value of an action.
    #[schemars(rename = "QueryParamKind")]
    Parameter, "a kind of parameter" { Text = "text", Number = "number", Date = "date", Boolean = "boolean" }
}

/// How long a text may be that a tile gives for one, in UTF-16 units.
const TEXT_MAX: usize = 1000;

impl Parameter {
    /// What is wrong with a value that a tile gives for one of this kind, which may be null too.
    pub fn fault(self, value: &Value) -> Option<&'static str> {
        match (self, value) {
            (_, Value::Null) | (Self::Number, Value::Number(_)) | (Self::Boolean, Value::Bool(_)) => None,
            (Self::Text, Value::String(text)) if units(text) > TEXT_MAX => Some("has more than 1000 characters"),
            (Self::Text, Value::String(text)) if text.contains('\0') => Some("must not contain a NUL character"),
            (Self::Text, Value::String(_)) => None,
            (Self::Date, Value::String(date)) if clock::day(date).is_some() || clock::moment(date).is_some() => None,
            (Self::Text, _) => Some("must be a text"),
            (Self::Number, _) => Some("must be a finite number"),
            (Self::Boolean, _) => Some("must be true or false"),
            (Self::Date, _) => Some("must be a date such as \"2026-11-27\" or a date and time with its time zone, such as \"2026-11-27T07:00:00Z\""),
        }
    }
}

impl Reading<'_> {
    pub(super) fn queries(&mut self, value: &Value) -> IndexMap<String, Query> {
        let mut queries = IndexMap::new();
        let Value::Object(object) = value else {
            self.error("queries must be an object of named queries, such as { \"weeks\": { \"sql\": \"select ... where day >= $1\", \"params\": [\"date\"] } }; they are left out");
            return queries;
        };
        if object.len() > QUERIES_MAX {
            self.error(format!("queries may name at most {QUERIES_MAX} queries; they are left out"));
            return queries;
        }
        for (name, query) in json::entries(object) {
            if !is_name(name, 40, b'_') {
                let name = json::quoted(first_units(name, 40));
                self.error(format!("{name} is not a query name: lower case letters, digits and \"_\", starting with a letter, at most 40; the query is left out"));
                continue;
            }
            match Query::read(query) {
                Ok(query) => _ = queries.insert(name.clone(), query),
                Err(what) => self.error(format!("queries.{name} {what}; the query is left out")),
            }
        }
        queries
    }
}

impl Query {
    fn read(value: &Value) -> Result<Self, String> {
        let object: &Map<_, _> = value.as_object().ok_or("must be { \"sql\": \"select ...\", \"params\": [...] }")?;
        if let Some((key, _)) = json::entries(object).find(|(key, _)| *key != "sql" && *key != "params") {
            return Err(format!("has {}, which a query does not have: only \"sql\" and \"params\"", json::quoted(first_units(key, 40))));
        }
        let sql = object.get("sql").and_then(Value::as_str).filter(|sql| !trim(sql).is_empty()).ok_or("needs \"sql\": one statement of text")?;
        if units(sql) > SQL_MAX {
            return Err(format!("has more than {SQL_MAX} characters of SQL"));
        }
        let parameters = match object.get("params") {
            None | Some(Value::Null) => Some(Vec::new()),
            Some(kinds) => kinds.as_array().filter(|kinds| kinds.len() <= PARAMETERS_MAX).and_then(|kinds| kinds.iter().map(|kind| kind.as_str()?.parse().ok()).collect()),
        };
        let parameters: Vec<Parameter> = parameters.ok_or_else(|| {
            format!("\"params\" must be a list of at most {PARAMETERS_MAX} kinds, each \"text\", \"number\", \"date\" or \"boolean\", in the order of $1, $2, ...")
        })?;
        match sql::fault(sql, parameters.len()) {
            Some(fault) => Err(format!("cannot be a widget's query: {fault}")),
            None => Ok(Self { sql: sql.to_owned(), parameters }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{read, right, said};
    use serde_json::{Map, Value, json};

    #[test]
    fn a_query_that_is_not_right_is_left_out_alone() {
        let queries = json!({
            "weeks": { "sql": "select km from weekly where week >= $1", "params": ["date"] }, "Bad": { "sql": "select 1" }, "a": "select 1", "b": { "sql": " " },
            "c": { "sql": "select 1", "limit": 5 }, "d": { "sql": "select $1", "params": ["int"] }, "e": { "sql": "delete from weekly" }, "f": { "sql": format!("select '{}'", "x".repeat(8000)) },
        });
        let (tile, said) = read(json!({ "queries": queries }));
        assert_eq!(json!(tile.unwrap().queries), json!({ "weeks": queries["weeks"] }));
        let every = [
            "\"Bad\" is not a query name: lower case letters, digits and \"_\", starting with a letter, at most 40",
            "queries.a must be { \"sql\": \"select ...\", \"params\": [...] }",
            "queries.b needs \"sql\": one statement of text",
            "queries.c has \"limit\", which a query does not have: only \"sql\" and \"params\"",
            "queries.d \"params\" must be a list of at most 10 kinds, each \"text\", \"number\", \"date\" or \"boolean\", in the order of $1, $2, ...",
            "queries.e cannot be a widget's query: it must start with SELECT or WITH: a widget's query only reads",
            "queries.f has more than 8000 characters of SQL",
        ];
        assert_eq!(said, every.map(|what| format!("{what}; the query is left out")));
        assert_eq!(json!(right(json!({ "queries": { "a": { "sql": "select 1", "params": null } } })).queries), json!({ "a": { "sql": "select 1", "params": [] } }));
    }

    #[test]
    fn a_tile_has_twenty_queries_at_most() {
        let queries = |count: u8| (0..count).map(|at| (format!("q{at}"), json!({ "sql": "select 1" }))).collect::<Map<String, Value>>();
        assert_eq!(right(json!({ "queries": queries(20) })).queries.len(), 20);
        assert_eq!(said(json!({ "queries": queries(21) })), ["queries may name at most 20 queries; they are left out"]);
        assert_eq!(said(json!({ "queries": [] })).len(), 1);
    }
}
