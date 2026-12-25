use tilee_storage::{Back, Moved, Moving, Refusal, Removal, WorkspaceMode, WorkspaceRequest, WorkspaceToken};

use super::{DAY, HOUR, NOW, Server, later};

impl Server {
    fn moves(&self, account: &'static str, to: WorkspaceMode) -> Option<Moved> {
        self.now(move |everyone| everyone.move_workspace(account, to))
    }

    fn moving(&self, account: &'static str) -> Moving {
        self.now(|everyone| everyone.moving(account))
    }
}

const HUB: WorkspaceMode = WorkspaceMode::Hub;

fn moved(from: WorkspaceMode, to: WorkspaceMode, back: Option<Back>) -> Option<Moved> {
    Some(Moved { from, to, back })
}

#[test]
fn a_workspace_takes_the_hubs_board_over_and_gives_it_back() {
    let server = Server::with_people();
    assert_eq!(server.moving("1"), Moving::default());
    assert_eq!(server.moves("1", HUB), moved(HUB, HUB, None));
    assert_eq!(server.moves("1", WorkspaceMode::Byo), moved(HUB, WorkspaceMode::Byo, None));
    let handover = server.moving("1").handover.unwrap();
    assert_eq!(handover.len(), 40);
    // Another workspace is given the same board.
    server.moves("1", WorkspaceMode::Provisioned);
    assert_eq!(server.moving("1").handover.as_ref(), Some(&handover));
    let handed_over = |handover: &str| {
        let handover = handover.to_owned();
        server.now(move |everyone| everyone.handed_over("1", &handover))
    };
    assert_eq!((handed_over("another"), handed_over(&handover), handed_over(&handover)), (false, true, false));

    assert_eq!(server.moves("1", HUB), moved(WorkspaceMode::Provisioned, HUB, Some(Back::Taken)));
    assert_eq!(server.moving("1"), Moving { handover: None, back: Some(Back::Taken) });
    let back = server.now(|everyone| everyone.boards_back());
    assert_eq!(back.iter().map(|board| (&*board.user, board.back)).collect::<Vec<_>>(), [("1", Back::Taken)]);
    let brought_back = |how| server.now(move |everyone| everyone.brought_back("1", how));
    brought_back(Back::Waited);
    assert_eq!(server.moving("1").back, Some(Back::Taken));
    brought_back(Back::Taken);
    assert_eq!((server.moving("1").back, server.moves("4", HUB)), (None, None));
}

#[test]
fn a_board_that_no_workspace_took_is_the_hubs_as_it_was() {
    let server = Server::with_people();
    server.moves("1", WorkspaceMode::Byo);
    let waited = moved(WorkspaceMode::Byo, HUB, Some(Back::Waited));
    assert_eq!(server.moves("1", HUB), waited);
    // It goes out again before it was brought back, and still nobody takes it.
    server.moves("1", WorkspaceMode::Byo);
    assert_eq!((server.moving("1").back, server.moves("1", HUB)), (None, waited));
}

#[test]
fn an_account_has_one_token_for_its_workspace() {
    let server = Server::with_people();
    let token = || server.now(|everyone| everyone.workspace_token("1"));
    let set = |account: &'static str, token: &'static str, own| server.now(move |everyone| everyone.set_workspace_token(account, token, own));
    let end = |token: Option<&'static str>| server.now(move |everyone| everyone.end_workspace_token("1", token));
    assert_eq!((token(), set("4", "t", false), set("1", "t", true)), (None, false, true));
    server.now(|everyone| everyone.token("t", false));
    assert_eq!(token(), Some(WorkspaceToken { created_at: NOW.to_string(), own: true, first_used_at: Some(NOW.to_string()) }));
    set("1", "u", false);
    assert_eq!(token(), Some(WorkspaceToken { created_at: NOW.to_string(), own: false, first_used_at: None }));
    // One that made room for another is not to end that.
    assert_eq!((end(Some("t")), end(Some("u")), end(None)), (false, true, false));
    set("1", "v", false);
    assert_eq!((end(None), token()), (true, None));
}

#[test]
fn a_person_asks_for_a_workspace_while_there_is_a_place() {
    let server = Server::with_people();
    let request = |person: &'static str, places, job: &'static str| server.now(move |everyone| everyone.request(person, places, job, later(DAY)));
    let requested = || server.now(|everyone| everyone.requested("1"));
    assert_eq!(request("1", 0, "job"), Err(Refusal::NoPlacesLeft));
    assert_eq!((request("3", 9, "job"), request("4", 9, "job")), (Err(Refusal::NotFound), Err(Refusal::NotFound)));
    assert_eq!((requested(), request("1", 1, "job")), (None, Ok(())));
    assert_eq!(requested(), Some(WorkspaceRequest { requested_at: NOW, ends_at: later(DAY) }));
    assert_eq!(server.finds::<String>("SELECT handle || ' ' || state FROM workspace_jobs WHERE id = 'job'"), "anna queued");
    assert_eq!((request("1", 9, "again"), request("2", 1, "another")), (Err(Refusal::NotHub), Err(Refusal::NoPlacesLeft)));

    let over = |after| server.at(later(after), |everyone| everyone.requests_over());
    assert_eq!((over(HOUR), over(DAY)), (vec![], vec!["1".to_owned()]));
    // Without a workspace the board is the hub's again, as no workspace had taken it.
    let give_up = || server.now(|everyone| everyone.give_up_request("1"));
    assert_eq!((give_up(), give_up()), (moved(WorkspaceMode::Provisioned, HUB, Some(Back::Waited)), None));

    server.does("DELETE FROM workspace_jobs WHERE id = ?", &["job"]);
    request("1", 1, "job").unwrap();
    let finish = || server.now(|everyone| everyone.end_request("1"));
    assert_eq!((finish(), finish(), give_up()), (true, false, None));
    assert_eq!(server.finds::<String>("SELECT workspace_mode FROM users WHERE id = '1'"), "provisioned");
}

#[test]
fn a_workspace_uses_its_place_until_it_is_removed() {
    let server = Server::with_people();
    let used = || server.now(|everyone| everyone.places(9)).used;
    // A mode alone is no workspace yet.
    server.does("UPDATE users SET workspace_mode = 'provisioned' WHERE id = ?", &["1"]);
    assert_eq!(used(), 0);
    server.now(|everyone| everyone.queue_create("anna", "a"));
    assert_eq!(used(), 1);
    server.does("UPDATE workspace_jobs SET state = 'failed'", &[]);
    assert_eq!(used(), 0);
    server.gives_token("1", "t", false);
    // A workspace that the person runs takes none.
    server.gives_token("2", "u", true);
    assert_eq!(used(), 1);

    server.delete("1", "marked");
    server.does("DELETE FROM users WHERE id = ?", &["1"]);
    assert_eq!(used(), 0);
    for (job, uses) in [("a job", 1), ("removed", 0), ("none", 0), ("no_provisioner", 1)] {
        server.does("UPDATE account_deletions SET job = ?", &[job]);
        assert_eq!(used(), uses, "{job}");
    }
    let (deleted, until, reason) = ("2026-12-24T07:00:00.000Z", "2026-12-31", "no_provisioner");
    let add = || server.now(|everyone| everyone.add_removal("anna", deleted, until, reason));
    assert_eq!((add(), add(), used()), (true, false, 1));
    server.does("DELETE FROM account_deletions", &[]);
    assert_eq!(used(), 1);
    let removal = Removal { handle: "anna".into(), deleted_at: deleted.into(), since: NOW.to_string(), until: until.into(), reason: reason.into() };
    assert_eq!(server.now(|everyone| everyone.removals()), [removal]);
    let end = || server.now(|everyone| everyone.end_removal("anna"));
    assert_eq!((end(), end(), used()), (true, false, 0));
}
