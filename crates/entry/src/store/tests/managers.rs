use tilee_storage::{Profile, Time};

use super::{DAY, HOUR, NOW, Server, acting, later};
use crate::store::managers::{self, Limits};
use crate::store::{Outcome, Refusal};

/// So many page accounts of a person's, and nothing else counts.
pub const fn at_most(managed: i64) -> Limits {
    Limits { managed, in_a_day: None, accounts: None }
}

impl Server {
    /// Makes a page account of this name for a person. Its id is the name with an `!` after it.
    pub fn makes(&self, now: Time, person: &'static str, handle: &'static str, limits: Limits) -> Result<(), Refusal> {
        let id = format!("{handle}!");
        self.at(now, move |everyone| managers::create_page_account(everyone, &id, handle, "A name", person, limits, false)).map(|made| assert_eq!(made.unwrap().handle, handle))
    }

    pub fn owner(&self, account: &'static str) -> Option<String> {
        self.now(|everyone| managers::owner(everyone, account))
    }

    /// Later than whoever made it.
    pub fn adds_manager(&self, account: &'static str, person: &'static str, most: i64) -> Outcome<bool> {
        self.at(later(HOUR), move |everyone| managers::add_manager(everyone, account, person, most))
    }

    /// A program of a person's publishes tiles to the page account.
    pub fn publishes(&self, account: &str, person: &str, source: &str) {
        let sql = "INSERT INTO publish_sources (id, user_id, name, token_hash, widgets, sites, place, created_at, created_by) VALUES (?1, ?2, ?1, ?1, '[]', '[]', 0, ?1, ?3)";
        self.does(sql, &[source, account, person]);
    }
}

fn handles(accounts: Vec<Profile>) -> Vec<String> {
    accounts.into_iter().map(|account| account.handle).collect()
}

#[test]
fn whoever_makes_a_page_account_owns_it() {
    let server = Server::with_people();
    server.makes(NOW, "2", "club", at_most(3)).unwrap();
    assert_eq!(server.owner("club!").as_deref(), Some("2"));
    let manages = |person: &'static str, account: &'static str| server.now(move |everyone| managers::manages(everyone, person, account));
    assert!(manages("2", "club!") && !manages("1", "club!") && !manages("2", "1"));
    assert_eq!((server.adds_manager("club!", "1", 1), server.adds_manager("club!", "3", 9)), (Err(Refusal::TooMany), Err(Refusal::NotAPerson)));
    assert_eq!((server.adds_manager("club!", "1", 2), server.adds_manager("club!", "1", 2)), (Ok(true), Ok(false)));
    let only_annas = || handles(server.now(|everyone| managers::only_managed_by(everyone, "1")));
    assert_eq!(handles(server.now(|everyone| managers::managers(everyone, "club!"))), ["berta", "anna"]);
    assert_eq!(handles(server.now(|everyone| everyone.managed_by("1"))), ["club", "choir"]);
    assert_eq!(only_annas(), ["choir"]);

    // Whoever is being deleted owns nothing any longer.
    server.delete("2", "marked");
    assert_eq!(server.owner("club!").as_deref(), Some("1"));
    assert_eq!(only_annas(), ["choir", "club"]);
}

#[test]
fn a_person_makes_so_many_page_accounts() {
    let server = Server::with_people();
    assert_eq!(server.makes(NOW, "1", "club", at_most(1)), Err(Refusal::TooMany));
    assert_eq!(server.makes(NOW, "3", "club", at_most(9)), Err(Refusal::NotAPerson));
    assert_eq!(server.makes(NOW, "1", "berta", at_most(9)), Err(Refusal::Taken));
    assert_eq!(server.makes(NOW, "1", "club", Limits { accounts: Some(3), ..at_most(9) }), Err(Refusal::AccountsFull));

    // Two in a day, also when the first is deleted again.
    let two_a_day = Limits { in_a_day: Some(2), ..at_most(9) };
    server.makes(NOW, "1", "club", two_a_day).unwrap();
    server.does("DELETE FROM users WHERE handle = ?", &["club"]);
    server.makes(later(HOUR), "1", "team-a", two_a_day).unwrap();
    assert_eq!(server.makes(later(2 * HOUR), "1", "team-b", two_a_day), Err(Refusal::TooManyToday { retry_at: later(DAY) }));
    // Nobody counts those that whoever runs the server makes.
    server.makes(later(2 * HOUR), "1", "team-b", at_most(9)).unwrap();
    server.makes(later(DAY), "1", "team-c", two_a_day).unwrap();
}

#[test]
fn a_manager_may_leave_and_only_the_owner_takes_another_off() {
    let server = Server::with_people();
    server.joins("5", "carla");
    for person in ["2", "5"] {
        server.adds_manager("3", person, 9).unwrap();
    }
    assert!(server.start("2", "b") && server.act_as("b", Some("3")));
    server.publishes("3", "2", "s");
    server.publishes("3", "2", "r");
    server.publishes("3", "1", "of anna");

    // The sources that ended with it.
    let remove = |person: &'static str, asker: &'static str| {
        let removed = server.now(move |everyone| managers::remove_manager(everyone, "3", person, asker));
        removed.map(|sources| sources.into_iter().map(|source| source.id).collect::<Vec<_>>())
    };
    assert_eq!((remove("2", "5"), remove("1", "2")), (Err(Refusal::NotOwner), Err(Refusal::NotOwner)));
    assert_eq!(remove("4", "1"), Err(Refusal::NotFound));
    assert_eq!(remove("2", "1").unwrap(), ["r", "s"]);
    assert_eq!(server.finds::<String>("SELECT group_concat(id) FROM publish_sources"), "of anna");
    assert_eq!(server.acts(NOW, "b"), acting("2", "2"));

    // The owner leaves, and the next one is it.
    assert_eq!(remove("1", "1").unwrap(), ["of anna"]);
    assert_eq!(server.owner("3").as_deref(), Some("5"));
    assert_eq!(remove("5", "5"), Err(Refusal::Last));
}
