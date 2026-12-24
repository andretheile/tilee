//! The answers of the last seconds, in memory: who asks the same again gets them without asking the workspace.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tilee_storage::Time;

use super::answer::{Given, Rows};

/// How long an answer is given again.
const FRESH: i64 = 10_000;
/// All of them together take at most this many bytes.
const MOST: usize = 32 * 1024 * 1024;

/// What was answered, by the account whose workspace it was, and the question.
#[derive(Default)]
pub(super) struct Fresh(Mutex<Memory>);

#[derive(Default)]
struct Memory {
    accounts: HashMap<Arc<str>, HashMap<Arc<str>, Held>>,
    /// Every answer that was put in, the oldest first, with its number: one that has gone or was replaced is not there under
    /// it any more.
    order: VecDeque<(u64, Time, Arc<str>, Arc<str>)>,
    numbers: u64,
    bytes: usize,
}

struct Held {
    number: u64,
    rows: Arc<Rows>,
    as_of: Time,
}

impl Fresh {
    pub fn get(&self, account: &str, question: &str, now: Time) -> Option<Given> {
        let mut memory = self.memory();
        memory.drop_oldest(|_, at| at.0 <= now.0 - FRESH);
        let held = memory.accounts.get(account)?.get(question)?;
        Some(Given { rows: Arc::clone(&held.rows), as_of: held.as_of, stale: Some(false) })
    }

    pub fn put(&self, account: &Arc<str>, question: &Arc<str>, given: &Given) {
        let mut memory = self.memory();
        memory.remove(account, question, None);
        memory.bytes += given.rows.size();
        memory.numbers += 1;
        let number = memory.numbers;
        memory.order.push_back((number, given.as_of, Arc::clone(account), Arc::clone(question)));
        let held = Held { number, rows: Arc::clone(&given.rows), as_of: given.as_of };
        memory.accounts.entry(Arc::clone(account)).or_default().insert(Arc::clone(question), held);
        memory.drop_oldest(|bytes, _| bytes > MOST);
    }

    /// The account's queries may answer something else now.
    pub fn forget(&self, account: &str) {
        let mut memory = self.memory();
        let gone = memory.accounts.remove(account).into_iter().flatten().map(|(_, held)| held.rows.size()).sum::<usize>();
        memory.bytes -= gone;
    }

    fn memory(&self) -> MutexGuard<'_, Memory> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Memory {
    /// Drops the oldest while `goes`, which is given how many bytes there are and from when that one is.
    fn drop_oldest(&mut self, goes: impl Fn(usize, Time) -> bool) {
        while let Some((number, _, account, question)) = self.order.pop_front_if(|(_, at, ..)| goes(self.bytes, *at)) {
            self.remove(&account, &question, Some(number));
        }
    }

    /// Removes the answer to this question; with a `number`, only that one.
    fn remove(&mut self, account: &str, question: &str, number: Option<u64>) {
        let Some(questions) = self.accounts.get_mut(account) else { return };
        if questions.get(question).is_some_and(|held| number.is_none_or(|number| number == held.number))
            && let Some(held) = questions.remove(question)
        {
            self.bytes -= held.rows.size();
        }
        if questions.is_empty() {
            self.accounts.remove(account);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn given(at: i64, letters: usize) -> Given {
        let rows = format!(r#"{{"columns":[{{"name":"a","type":"text"}}],"rows":[["{}"]],"more":false}}"#, "x".repeat(letters));
        Given { rows: Arc::new(serde_json::from_str(&rows).unwrap()), as_of: Time(at), stale: Some(false) }
    }

    impl Fresh {
        fn puts(&self, account: &str, question: &str, given: &Given) {
            self.put(&account.into(), &question.into(), given);
        }

        fn at(&self, account: &str, question: &str, now: i64) -> Option<i64> {
            self.get(account, question, Time(now)).map(|given| given.as_of.0)
        }
    }

    #[test]
    fn an_answer_is_given_for_ten_seconds() {
        let fresh = Fresh::default();
        fresh.puts("anna", "q", &given(0, 5));
        assert_eq!((fresh.at("anna", "q", 9999), fresh.at("ben", "q", 0), fresh.at("anna", "r", 0)), (Some(0), None, None));
        fresh.puts("anna", "q", &given(5000, 5));
        assert_eq!((fresh.at("anna", "q", 14_999), fresh.at("anna", "q", 15_000)), (Some(5000), None), "the first one's time says nothing of the second");
        let memory = fresh.memory();
        assert!(memory.accounts.is_empty() && memory.order.is_empty() && memory.bytes == 0);
    }

    #[test]
    fn an_accounts_answers_are_forgotten_together() {
        let fresh = Fresh::default();
        for (account, question) in [("anna", "q"), ("anna", "r"), ("ben", "q")] {
            fresh.puts(account, question, &given(0, 5));
        }
        fresh.forget("anna");
        assert_eq!((fresh.at("anna", "q", 0), fresh.at("anna", "r", 0), fresh.at("ben", "q", 0)), (None, None, Some(0)));
        fresh.puts("anna", "q", &given(1, 5));
        fresh.forget("ben");
        assert_eq!(fresh.memory().bytes, given(1, 5).rows.size());
    }

    #[test]
    fn the_oldest_go_when_there_are_too_many() {
        let fresh = Fresh::default();
        for at in 0..40 {
            fresh.puts("anna", &at.to_string(), &given(at, 1024 * 1024));
        }
        let kept: Vec<_> = (0..40).filter(|at| fresh.at("anna", &at.to_string(), 40).is_some()).collect();
        assert_eq!(kept, (9..40).collect::<Vec<_>>());
        assert!(fresh.memory().bytes <= MOST);
    }
}
