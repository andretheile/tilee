use tilee_storage::{Choices, Count, Kind, Outcome, Profile, Refusal, State, Terms, WorkspaceMode};

use super::sign_in::acting;
use super::{NOW, Server, later};

impl Server {
    fn account(&self, id: &'static str) -> Option<Profile> {
        self.now(|everyone| everyone.account(id))
    }

    fn called(&self, handle: &'static str) -> Option<Profile> {
        self.now(|everyone| everyone.called(handle))
    }

    fn handle(&self, id: &'static str) -> Option<String> {
        self.now(|everyone| everyone.handle(id))
    }

    pub fn state(&self, account: &'static str) -> State {
        self.now(|everyone| everyone.state(account))
    }

    pub fn choices(&self, account: &'static str) -> Option<Choices> {
        self.now(|everyone| everyone.choices(account))
    }

    fn builds(&self, person: &'static str) -> bool {
        self.choices(person).unwrap().builder
    }

    /// Whether that changed something.
    fn suspends(&self, account: &'static str, suspended: bool) -> bool {
        self.now(move |everyone| everyone.suspend(account, suspended))
    }
}

#[test]
fn an_account_is_known_by_its_id_and_by_its_handle() {
    let server = Server::with_people();
    let choir = Profile {
        id: "3".into(),
        handle: "choir".into(),
        name: "The choir".into(),
        created_at: "2026-12-01T00:00:00.000Z".into(),
        kind: Kind::Page,
        workspace_mode: WorkspaceMode::Hub,
    };
    assert_eq!((server.account("3").as_ref(), server.called("choir").as_ref(), server.account("choir")), (Some(&choir), Some(&choir), None));
    server.now(|everyone| everyone.rename("3", "The big choir"));
    assert_eq!(server.account("3").unwrap().name, "The big choir");
}

#[test]
fn an_account_is_there_and_served_until_its_deletion_is_done() {
    let server = Server::with_people();
    assert_eq!((server.state("1"), server.state("4")), (State::Served, State::Unknown));
    server.suspend("1");
    // Nobody who is served manages the choir any more.
    assert_eq!((server.state("1"), server.state("3")), (State::Suspended, State::Suspended));
    server.delete("2", "marked");
    assert_eq!(server.state("2"), State::Deleting);
    server.does("DELETE FROM users WHERE id = ?", &["2"]);
    assert_eq!(server.state("2"), State::Deleted);
    // Who deletes the rest of it still knows whose it was.
    assert_eq!((server.handle("2").as_deref(), server.called("berta")), (Some("berta"), None));
    server.does("DELETE FROM account_deletions WHERE user_id = ?", &["2"]);
    assert_eq!((server.state("2"), server.handle("2")), (State::Unknown, None));
}

#[test]
fn an_account_that_is_being_deleted_does_not_count() {
    let server = Server::with_people();
    let count = || server.now(|everyone| everyone.count());
    assert_eq!(count(), Count { accounts: 3, persons: 2 });
    server.suspend("1");
    server.delete("2", "marked");
    assert_eq!(count(), Count { accounts: 2, persons: 1 });
}

#[test]
fn an_account_has_what_it_chose() {
    let server = Server::with_people();
    let nothing = Choices { language: None, timezone: None, terms: None, has_password: false, builder: true };
    assert_eq!(server.choices("1").as_ref(), Some(&nothing));
    let language = |language: &'static str, first| server.now(move |everyone| everyone.set_language("1", language, first));
    language("de", true);
    language("fr", true);
    assert_eq!(server.choices("1").unwrap().language.as_deref(), Some("de"));
    language("fr", false);
    let timezone = || server.now(|everyone| everyone.set_timezone("1", "Europe/Berlin"));
    assert_eq!((timezone(), timezone()), (true, false));
    let accept = |person: &'static str| server.now(|everyone| everyone.accept_terms(person, "the hash of the terms"));
    assert_eq!((accept("1"), accept("3"), accept("4")), (true, false, false));
    let terms = Terms { hash: "the hash of the terms".into(), at: NOW.to_string() };
    let chose = Choices { language: Some("fr".into()), timezone: Some("Europe/Berlin".into()), terms: Some(terms), ..nothing };
    assert_eq!((server.choices("1"), server.choices("4")), (Some(chose), None));
}

#[test]
fn an_administrator_takes_the_builder_from_a_person_and_gives_it_back() {
    let server = Server::with_people();
    let set = |person: &'static str, on| -> Outcome<bool> { server.now(move |everyone| everyone.set_builder(person, on)) };
    assert_eq!((set("1", true), set("1", false), set("1", false)), (Ok(false), Ok(true), Ok(false)));
    assert_eq!((server.builds("1"), server.builds("2")), (false, true));
    assert_eq!((set("1", true), server.builds("1")), (Ok(true), true));
    assert_eq!((set("3", false), set("4", false)), (Err(Refusal::NotAPerson), Err(Refusal::NotFound)));

    let for_new = || server.now(|everyone| everyone.builder_for_new());
    assert!(for_new());
    server.now(|everyone| everyone.set_builder_for_new(false));
    assert!(!for_new());
    server.joins("5", "carla");
    assert_eq!((server.builds("5"), server.builds("1")), (false, true));
}

#[test]
fn a_suspended_account_is_signed_out_and_nobody_acts_for_it() {
    let server = Server::with_people();
    assert!(server.start("1", "a") && server.act_as("a", Some("3")) && server.start("2", "b"));
    assert_eq!((server.suspends("3", true), server.suspends("3", true), server.suspends("2", true)), (true, false, true));
    assert_eq!((server.suspends("3", false), server.suspends("2", false), server.suspends("2", false)), (true, true, false));
    assert_eq!((server.acts(later(1), "a"), server.acts(later(1), "b")), (acting("1", "1"), None));
}
