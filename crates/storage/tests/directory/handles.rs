use tilee_storage::{ListedWorkspace, Retired};

use super::{DAY, NOW, Server, later};

const YEAR: i64 = 365 * DAY;

#[test]
fn a_handle_is_retired_for_a_year() {
    let server = Server::with_people();
    server.now(|everyone| everyone.retire("berta"));
    let was_deleted = |ms, handle: &'static str| server.at(later(ms), move |everyone| everyone.was_deleted(handle));
    assert_eq!((was_deleted(0, "berta"), was_deleted(0, "carla")), (true, false));
    assert_eq!((was_deleted(YEAR - 1, "berta"), was_deleted(YEAR, "berta")), (true, false));
    let left = |ms| {
        server.at(later(ms), |everyone| everyone.forget_retired());
        server.finds::<i64>("SELECT COUNT(*) FROM retired_handles")
    };
    assert_eq!((left(YEAR - 1), left(YEAR)), (1, 0));
}

#[test]
fn a_copy_of_the_retired_handles_is_put_back_but_for_the_old_ones() {
    let (server, restored) = (Server::with_people(), Server::with_people());
    let keeps = |server: &Server, copy: Vec<Retired>| server.now(move |everyone| everyone.keep_retired(&copy));
    server.now(|everyone| everyone.retire("berta"));
    let retired = keeps(&server, Vec::new());
    assert_eq!(retired.len(), 1);
    let long_ago = Retired { hash: "00".into(), retired_at: later(-YEAR - DAY) };
    assert_eq!(keeps(&restored, retired.iter().cloned().chain([long_ago]).collect()), retired);
    assert_eq!(restored.now(|everyone| everyone.retired_at("berta")), Some(NOW.to_string()));
}

#[test]
fn a_machine_says_which_workspaces_it_has() {
    let server = Server::with_people();
    let inventory = r#"{"workspaces":[{"handle":"carla"},{"handle":"dora"}]}"#;
    server.does("INSERT INTO provisioners (machine, token_hash, created_at, reported_at, inventory) VALUES ('cloud', 'h', '', '2026-12-24T00:00:00.000Z', ?)", &[inventory]);
    server.does("INSERT INTO provisioners (machine, token_hash, created_at, inventory) VALUES ('old', 'i', '', ?)", &["no JSON"]);
    let listed = |handle: &'static str| server.now(move |everyone| everyone.listed_workspace(handle));
    let there = ListedWorkspace { machine: "cloud".into(), reported_at: Some("2026-12-24T00:00:00.000Z".into()) };
    assert_eq!((listed("dora"), listed("emma")), (Some(there), None));
}
