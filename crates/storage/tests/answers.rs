//! What the store promises about the last answers of the tiles' queries.

mod support;

use serde_json::json;
use support::{Hub, NOW, tiles};
use tilee_storage::Time;
use tilee_storage::tiles::{Asker, NewAnswer, Query};

const OWNER: Asker = Asker::Owner;
const VISITOR: Asker = Asker::Visitor;

impl Hub {
    /// Keeps an answer of this many bytes, that many seconds after the first.
    fn keeps(&self, query: &str, key: &str, asker: Asker, second: i64, bytes: usize) -> bool {
        let new = NewAnswer { tile: "runs".into(), query: query.into(), asker, key: key.into(), sql_hash: "h".into(), as_of: Time(NOW.0 + second * 1000) };
        let answer = format!("{key} {}", "x".repeat(bytes));
        self.store.change("anna", move |own| own.keep_answer(&new, &answer)).wait().unwrap()
    }

    /// Those of these that are kept, by their keys.
    fn kept<'a>(&self, query: &'static str, keys: &[&'a str]) -> Vec<&'a str> {
        let is_kept = |key: &str| {
            let key = key.to_owned();
            self.store.look("anna", move |own| own.last_answer("runs", query, &key, "h")).wait().unwrap().is_some()
        };
        keys.iter().filter(|key| is_kept(key)).copied().collect()
    }
}

#[test]
fn the_newest_of_a_query_are_kept_for_the_owner_and_as_many_for_visitors() {
    let hub = Hub::with(json!({ "answersPerQuery": 2 }));
    assert!(hub.keeps("one", "own", OWNER, 0, 1));
    for (second, key) in (1..).zip(["a", "b", "a", "c"]) {
        assert!(hub.keeps("one", key, VISITOR, second, 1));
    }
    assert!(hub.keeps("two", "b", VISITOR, 9, 1));
    assert_eq!((hub.kept("one", &["own", "a", "b", "c"]), hub.kept("two", &["b"])), (vec!["own", "a", "c"], vec!["b"]));
}

#[test]
fn the_newest_answer_is_given_whoever_asked() {
    let hub = Hub::new();
    let last = || hub.store.look("anna", |own| own.last_answer("runs", "one", "k", "h")).wait().unwrap().map(|(kept, answer)| (kept.as_of.0 - NOW.0, answer.unwrap()));
    assert_eq!(last(), None);
    hub.keeps("one", "k", VISITOR, 2, 1);
    hub.keeps("one", "k", OWNER, 1, 2);
    assert_eq!(last(), Some((2000, "k x".into())));
    hub.keeps("one", "k", OWNER, 3, 3);
    assert_eq!(last(), Some((3000, "k xxx".into())));
}

#[test]
fn over_their_budget_the_oldest_go_and_visitors_before_the_owners() {
    let hub = Hub::with(json!({ "answers": 100_000 }));
    let keeps = |key, asker, second| assert!(hub.keeps("one", key, asker, second, 30_000));
    for (second, (key, asker)) in (0..).zip([("own", OWNER), ("mine", OWNER), ("a", VISITOR), ("b", VISITOR)]) {
        keeps(key, asker, second);
    }
    assert_eq!(hub.kept("one", &["own", "mine", "a", "b"]), ["own", "mine", "b"]);
    keeps("new", OWNER, 8);
    keeps("last", OWNER, 9);
    assert_eq!(hub.kept("one", &["own", "mine", "b", "new", "last"]), ["mine", "new", "last"]);
    // One that is larger than all may be is not worth the others.
    assert!(!hub.keeps("one", "huge", OWNER, 10, 120_000));
    assert_eq!(hub.kept("one", &["mine", "new", "last", "huge"]), ["mine", "new", "last"]);
}

#[test]
fn they_take_nothing_of_the_room_for_data() {
    let hub = Hub::new();
    hub.keeps("one", "k", OWNER, 0, 30_000);
    assert_eq!(hub.ask("anna", tiles(json!("usage"))), 0);
}

#[test]
fn an_answer_goes_with_its_query() {
    let hub = Hub::new();
    hub.keeps("one", "k", OWNER, 0, 1);
    hub.keeps("two", "k", OWNER, 0, 1);
    let query = |query: &str, sql_hash: &str| Query { tile: "runs".into(), query: query.into(), sql_hash: sql_hash.into() };
    let there = [query("one", "h"), query("two", "another")];
    assert_eq!(hub.store.change("anna", move |own| own.keep_answers_only(&there)).wait().unwrap(), 1);
    assert_eq!((hub.kept("one", &["k"]), hub.kept("two", &["k"])), (vec!["k"], vec![]));
}
