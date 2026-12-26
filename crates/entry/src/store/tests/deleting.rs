use tilee_storage::{Kind, Retired, State, Time, WorkspaceMode};

use super::managers::at_most;
use super::{HOUR, NOW, Server, acting, later};
use crate::store::deleting::{self, Begun, By, Deletion, TakenOff, With};
use crate::store::managers::Source;
use crate::store::{Outcome, Refusal};

impl Server {
    fn begins_with(&self, account: &'static str, with: With) -> Outcome<Begun> {
        self.now(move |everyone| deleting::begin_deletion(everyone, account, By::Person, &with, true))
    }

    /// A person has an account deleted, and with it the page accounts that nobody else manages.
    pub fn begins(&self, account: &'static str) {
        self.begins_with(account, With::All).unwrap();
    }

    fn deletion(&self, account: &'static str) -> Option<Deletion> {
        self.now(|everyone| deleting::deletion(everyone, account))
    }

    fn keeps_retired(&self, retired: Vec<Retired>) -> Vec<Retired> {
        self.now(move |everyone| everyone.keep_retired(&retired))
    }

    fn deletes_again(&self, now: Time) -> Vec<Vec<String>> {
        self.at(now, deleting::delete_again)
    }
}

#[test]
fn a_person_goes_with_the_page_accounts_that_nobody_else_manages() {
    let server = Server::with_people();
    server.makes(NOW, "1", "club", at_most(9)).unwrap();
    server.adds_manager("club!", "2", 9).unwrap();
    server.publishes("club!", "1", "s");
    let these = |handles: &[&str]| With::These(handles.iter().map(ToString::to_string).collect());
    let last_manager = Refusal::LastManager { page_accounts: vec!["choir".into()] };
    for named in [&[][..], &["club"], &["choir", "club"]] {
        assert_eq!(server.begins_with("1", these(named)).err().as_ref(), Some(&last_manager), "{named:?}");
    }
    assert_eq!((server.deletion("1"), server.problem("carla")), (None, None));

    let begun = server.begins_with("1", these(&["choir"]));
    let taken_off = TakenOff { account: "club!".into(), sources: vec![Source { id: "s".into(), name: "s".into() }] };
    assert_eq!(begun, Ok(Begun { accounts: vec!["1".into(), "3".into()], taken_off: vec![taken_off] }));
    assert_eq!((server.state("1"), server.state("3"), server.state("club!")), (State::Deleting, State::Deleting, State::Served));
    assert_eq!(server.owner("club!").as_deref(), Some("2"));
    assert_eq!((server.begins_with("1", With::All), server.begins_with("4", With::All)), (Err(Refusal::Deleting), Err(Refusal::NotFound)));
    let all = server.now(deleting::deletions);
    assert_eq!(all.iter().map(|deletion| &*deletion.handle).collect::<Vec<_>>(), ["anna", "choir"]);
}

#[test]
fn an_account_that_is_marked_is_out_at_once() {
    let server = Server::with_people();
    assert!(server.start("1", "a") && server.act_as("a", Some("3")) && server.start("2", "b"));
    assert!(server.starts_reset("2", "c"));
    server.sets_address("2", "b@example.org").unwrap();
    server.does("UPDATE users SET language = 'de', workspace_mode = 'provisioned' WHERE id = '2'", &[]);
    server.does("INSERT INTO notice_seen (user_id, key) VALUES ('1', 'share:2/tile'), ('1', 'share:3/tile')", &[]);

    server.begins("2");
    server.begins("3");
    let berta = Deletion {
        user: "2".into(),
        handle: "berta".into(),
        kind: Kind::Person,
        workspace: WorkspaceMode::Provisioned,
        by: By::Person,
        started_at: NOW,
        step: "marked".into(),
        step_at: NOW,
        mail_to: Some("B@EXAMPLE.ORG".into()),
        language: Some("de".into()),
        job: None,
        days: None,
    };
    assert_eq!(server.deletion("2"), Some(berta));
    assert_eq!((server.acts(NOW, "a"), server.acts(NOW, "b"), server.resets(NOW, "c")), (acting("1", "1"), None, None));
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM notice_seen"), 0);
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM retired_handles"), 2);
}

#[test]
fn one_process_at_a_time_goes_on_with_a_deletion() {
    let server = Server::with_people();
    server.begins("2");
    let lease = |now: Time, owner: &'static str| server.at(now, move |everyone| deleting::lease(everyone, "2", owner, Time(now.0 + HOUR)));
    let step = |after: &'static str, done: &'static str, owner: &'static str| server.now(move |everyone| deleting::step(everyone, "2", after, done, owner));
    let release = |owner: &'static str| server.now(|everyone| deleting::release(everyone, "2", owner));
    let end = |owner: &'static str| server.directory.look(|everyone| deleting::end_deletion(everyone, "2", owner)).wait().unwrap();
    assert!(!step("marked", "logout", "a"));
    assert!(lease(NOW, "a") && lease(later(1), "a") && !lease(later(1), "b"));
    assert!(step("marked", "logout", "a") && !step("marked", "logout", "a") && !step("logout", "mailed", "b"));
    // One that stopped has its lease until it runs out.
    assert!(!lease(later(HOUR), "b") && lease(later(HOUR + 1), "b") && !lease(later(HOUR + 2), "a"));
    assert!(!release("a") && !lease(later(HOUR + 2), "a"));
    assert!(release("b") && lease(NOW, "a"));

    assert!(server.now(|everyone| Ok(deleting::keep_job(everyone, "2", "a job")? && deleting::keep_days(everyone, "2", 7)?)));
    let deletion = server.deletion("2").unwrap();
    assert_eq!((deletion.job.as_deref(), deletion.days, &*deletion.step), (Some("a job"), Some(7), "logout"));
    assert!(!end("a") && step("logout", "mailed", "a") && !end("b") && end("a") && !end("a"));
    assert_eq!((server.deletion("2"), server.problem("berta")), (None, Some(Refusal::Taken)));
}

#[test]
fn an_account_that_a_backup_brings_back_is_deleted_again() {
    let server = Server::with_people();
    server.begins("1");
    let retired = server.keeps_retired(Vec::new());
    assert_eq!(retired.len(), 2);

    // The same server, whose database is older than the deletion. The copy of the retired handles is not.
    let restored = Server::with_people();
    assert!(restored.deletes_again(NOW).is_empty());
    restored.sets_address("1", "a@example.org").unwrap();
    let long_ago = Retired { hash: "00".into(), retired_at: later(-365 * 24 * HOUR - HOUR) };
    let copy = retired.iter().cloned().chain([long_ago]).collect();
    assert_eq!(restored.keeps_retired(copy), retired);
    assert_eq!(restored.deletes_again(NOW), [["1", "3"]]);
    let deletion = restored.deletion("1").unwrap();
    assert_eq!((deletion.by, deletion.mail_to), (By::Admin, None));
    assert_eq!(restored.state("2"), State::Served);
    assert!(restored.deletes_again(NOW).is_empty());
}

#[test]
fn whoever_has_a_retired_handle_later_is_not_deleted() {
    let server = Server::with_people();
    server.begins("2");
    server.does("DELETE FROM account_deletions", &[]);
    server.does("UPDATE users SET created_at = '2027-01-01T00:00:00.000Z' WHERE id = '2'", &[]);
    assert!(server.deletes_again(later(HOUR)).is_empty());
}
