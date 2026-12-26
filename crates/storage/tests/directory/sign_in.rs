use tilee_storage::{Acts, Clock, Directory, Error, Kind, Profile, Time, TokenOf, WorkspaceMode};

use super::{DAY, HOUR, NOW, Server, later, settings};

impl Server {
    pub fn start(&self, person: &'static str, session: &'static str) -> bool {
        self.now(move |everyone| everyone.start_session(person, session))
    }

    pub fn act_as(&self, session: &'static str, account: Option<&'static str>) -> bool {
        self.now(move |everyone| everyone.act_as(session, account))
    }

    /// The person and the account that a session acts for.
    pub fn acts(&self, now: Time, session: &'static str) -> Option<(String, String)> {
        self.at(now, move |everyone| everyone.acts(session)).map(|Acts { person, account }| (person, account))
    }

    fn token(&self, token: &'static str, answering: bool) -> Option<(String, bool)> {
        self.now(move |everyone| everyone.token(token, answering)).map(|TokenOf { account, first_use }| (account, first_use))
    }

    fn holds(&self, account: &'static str, token: &'static str, answering: bool) -> bool {
        self.now(move |everyone| everyone.holds(account, token, answering))
    }
}

pub fn acting(person: &str, account: &str) -> Option<(String, String)> {
    Some((person.into(), account.into()))
}

#[test]
fn a_session_signs_its_person_in_until_it_ends() {
    let server = Server::with_people();
    assert!(server.start("1", "s"));
    let anna = Profile {
        id: "1".into(),
        handle: "anna".into(),
        name: "Anna".into(),
        created_at: "2026-12-01T00:00:00.000Z".into(),
        kind: Kind::Person,
        workspace_mode: WorkspaceMode::Hub,
    };
    let found = server.now(|everyone| everyone.signed_in("s")).unwrap();
    assert_eq!((found.person, found.acting_as, found.renewed), (anna, None, false));
    assert_eq!(server.acts(NOW, "s"), acting("1", "1"));

    assert_eq!(server.acts(NOW, "another"), None);
    assert!(server.now(|everyone| everyone.end_session("s")));
    assert_eq!(server.acts(NOW, "s"), None);
}

#[test]
fn only_a_person_who_is_served_signs_in() {
    let server = Server::with_people();
    assert!(!server.start("3", "of the choir"));
    assert!(!server.start("4", "of nobody"));
    assert!(server.start("1", "a") && server.start("2", "b"));
    server.suspend("1");
    server.delete("2", "marked");
    assert_eq!((server.acts(NOW, "a"), server.acts(NOW, "b")), (None, None));
    assert_eq!(server.now(|everyone| everyone.signed_in("a")), None);
    assert!(!server.start("1", "c") && !server.start("2", "d"));
}

#[test]
fn a_session_lasts_thirty_days_from_its_last_use() {
    let server = Server::with_people();
    server.start("1", "s");
    let used = |now| server.at(now, |everyone| everyone.signed_in("s")).map(|found| found.renewed);
    assert_eq!(used(later(HOUR - 1)), Some(false));
    assert_eq!(used(later(HOUR)), Some(true));
    assert_eq!(used(later(HOUR + 1)), Some(false));
    // To ask whom it acts for is no use of it.
    assert_eq!(server.acts(later(30 * DAY), "s"), acting("1", "1"));
    assert_eq!(server.acts(later(HOUR + 30 * DAY), "s"), None);
    assert_eq!(used(later(HOUR + 30 * DAY)), None);

    assert_eq!(used(later(HOUR + 30 * DAY - 1)), Some(true));
    server.start("2", "old");
    server.at(later(30 * DAY), |everyone| everyone.forget_sessions());
    assert_eq!((server.acts(NOW, "old"), server.acts(NOW, "s")), (None, acting("1", "1")));
}

#[test]
fn a_session_acts_for_a_page_account_while_its_person_manages_it() {
    let server = Server::with_people();
    server.start("1", "a");
    server.start("2", "b");
    assert!(server.act_as("a", Some("3")));
    assert_eq!(server.acts(NOW, "a"), acting("1", "3"));
    let signed_in = || server.now(|everyone| everyone.signed_in("a")).unwrap();
    assert_eq!(signed_in().acting_as.unwrap().handle, "choir");
    // Neither for one that somebody else manages, nor for another person.
    assert!(!server.act_as("b", Some("3")) && !server.act_as("a", Some("2")) && !server.act_as("none", Some("3")));
    assert_eq!((server.acts(NOW, "a"), server.acts(NOW, "b")), (acting("1", "3"), acting("2", "2")));
    assert!(server.act_as("a", None));
    assert_eq!(server.acts(NOW, "a"), acting("1", "1"));

    server.act_as("a", Some("3"));
    server.manages("2", "3");
    server.does("DELETE FROM page_managers WHERE manager_id = ?", &["1"]);
    assert_eq!(server.acts(NOW, "a"), acting("1", "1"));
    signed_in();
    // Managing it again does not bring the session back to it.
    server.manages("1", "3");
    assert_eq!(server.acts(NOW, "a"), acting("1", "1"));

    server.act_as("a", Some("3"));
    server.suspend("3");
    assert_eq!(server.acts(NOW, "a"), acting("1", "1"));
}

#[test]
fn a_token_is_its_accounts_until_another_is_made() {
    let server = Server::with_people();
    server.gives_token("1", "t", false);
    assert_eq!(server.token("t", false), Some(("1".into(), false)));
    assert!(server.holds("1", "t", false) && !server.holds("2", "t", false));
    server.gives_token("1", "u", false);
    assert_eq!(server.token("t", false), None);
    assert!(!server.holds("1", "t", false) && server.holds("1", "u", false));
    server.suspend("1");
    assert_eq!((server.token("u", false), server.token("u", true)), (None, None));
}

#[test]
fn the_first_use_of_a_token_that_the_person_made_is_said_once() {
    let server = Server::with_people();
    server.gives_token("1", "t", true);
    assert!(server.holds("1", "t", false));
    assert_eq!(server.token("t", false), Some(("1".into(), true)));
    assert_eq!(server.token("t", false), Some(("1".into(), false)));
}

#[test]
fn a_page_account_is_served_while_one_of_its_managers_is() {
    let server = Server::with_people();
    server.manages("2", "3");
    server.gives_token("3", "t", false);
    server.suspend("1");
    assert_eq!(server.token("t", false), Some(("3".into(), false)));
    server.delete("2", "marked");
    assert_eq!(server.token("t", false), None);
}

#[test]
fn the_workspace_of_an_account_that_begins_to_be_deleted_may_only_answer() {
    let server = Server::with_people();
    server.gives_token("1", "t", false);
    for (step, answers) in [("marked", true), ("logout", true), ("ended", false)] {
        server.delete("1", step);
        assert_eq!((server.token("t", false).is_some(), server.token("t", true).is_some()), (false, answers), "{step}");
        assert_eq!((server.holds("1", "t", false), server.holds("1", "t", true)), (false, answers), "{step}");
    }
    server.delete("1", "marked");
    server.suspend("1");
    assert_eq!(server.token("t", true), None);
}

#[test]
fn processes_share_the_file_and_a_closed_directory_says_so() {
    let server = Server::with_people();
    let other = Directory::open(server.dir.path(), settings(), Clock::new()).unwrap();
    server.start("1", "s");
    let acts = || other.change(|everyone| everyone.acts("s")).wait();
    assert!(acts().unwrap().is_some());
    other.close();
    assert!(matches!(acts(), Err(Error::Closed)));
}
