use tilee_storage::{ListedWorkspace, Time};

use super::{DAY, NOW, Server, later};
use crate::store::joining::{self, NewInvitation};
use crate::store::{Refusal, handles};

const YEAR: i64 = 365 * DAY;

impl Server {
    fn problem_at(&self, now: Time, handle: &'static str, invite: Option<&'static str>, listed: bool) -> Option<Refusal> {
        self.at(now, move |everyone| handles::handle_problem(everyone, handle, invite, listed))
    }

    pub fn problem(&self, handle: &'static str) -> Option<Refusal> {
        self.problem_at(NOW, handle, None, false)
    }
}

const TAKEN: Option<Refusal> = Some(Refusal::Taken);

#[test]
fn an_account_cannot_have_a_name_that_is_the_servers_or_passes_for_it() {
    let server = Server::with_people();
    for handle in ["carla", "c-1", "123a"] {
        assert_eq!(server.problem(handle), None, "{handle}");
    }
    for handle in ["", "Carla", "-carla", "carla's"] {
        assert_eq!(server.problem(handle), Some(Refusal::Invalid), "{handle}");
    }
    // Two characters are few enough for the server's own addresses, and a number passes for an account's id.
    for handle in ["admin", "api", "support", "tilee", "ab", "812383687037029"] {
        assert_eq!(server.problem(handle), Some(Refusal::Reserved), "{handle}");
    }
}

#[test]
fn a_handle_is_taken_while_anything_goes_by_it() {
    let server = Server::with_people();
    assert_eq!((server.problem("anna"), server.problem("choir")), (TAKEN, TAKEN));
    server.delete("2", "marked");
    server.does("DELETE FROM users WHERE id = ?", &["2"]);
    assert_eq!(server.problem("berta"), TAKEN);
    server.does("DELETE FROM account_deletions WHERE user_id = ?", &["2"]);
    assert_eq!(server.problem("berta"), None);

    server.now(|everyone| everyone.add_removal("berta", "", "", "no_provisioner"));
    assert_eq!(server.problem("berta"), TAKEN);

    server.invites("i", Some("carla"));
    assert_eq!((server.problem("carla"), server.problem_at(NOW, "carla", Some("code of i"), false)), (TAKEN, None));
    assert_eq!(server.problem_at(later(7 * DAY), "carla", None, false), None);
}

#[test]
fn a_handle_is_retired_for_a_year() {
    let server = Server::with_people();
    server.begins("2");
    server.does("DELETE FROM users WHERE id = ?", &["2"]);
    server.does("DELETE FROM account_deletions WHERE user_id = ?", &["2"]);
    let was_deleted = |handle: &'static str| server.now(move |everyone| everyone.was_deleted(handle));
    assert_eq!((was_deleted("berta"), was_deleted("carla")), (true, false));
    assert_eq!((server.problem_at(later(YEAR - 1), "berta", None, false), server.problem_at(later(YEAR), "berta", None, false)), (TAKEN, None));
    server.forgets_ended(later(YEAR));
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM retired_handles"), 0);
}

#[test]
fn a_workspace_on_a_machine_keeps_its_handle_from_others() {
    let server = Server::with_people();
    let inventory = r#"{"workspaces":[{"handle":"carla"},{"handle":"dora"}]}"#;
    server.does("INSERT INTO provisioners (machine, token_hash, created_at, reported_at, inventory) VALUES ('cloud', 'h', '', '2026-12-24T00:00:00.000Z', ?)", &[inventory]);
    server.does("INSERT INTO provisioners (machine, token_hash, created_at, inventory) VALUES ('old', 'i', '', ?)", &["no JSON"]);
    assert_eq!(server.problem("carla"), TAKEN);
    // Unless an administrator says that it is the new account's own.
    assert_eq!(server.problem_at(NOW, "carla", None, true), None);
    let invitation = NewInvitation { listed: true, ..Server::invitation("i", Some("carla")) };
    server.now(move |everyone| joining::invite(everyone, &invitation)).unwrap();
    assert_eq!(server.problem_at(NOW, "carla", Some("code of i"), false), None);
    let listed = |handle: &'static str| server.now(move |everyone| everyone.listed_workspace(handle));
    let there = ListedWorkspace { machine: "cloud".into(), reported_at: Some("2026-12-24T00:00:00.000Z".into()) };
    assert_eq!((listed("dora"), listed("emma")), (Some(there), None));
}
