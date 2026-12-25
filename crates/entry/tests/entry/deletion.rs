//! Accounts that end for good: who may end one, and that nothing is left of it whatever happens meanwhile.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::live::Topic;
use tilee_kit::{Deleted, Deleting, Record};

use crate::world::{Answered, Browser, Lines, PASSWORD, World};

const KEPT: Duration = Duration::from_secs(20);

impl Browser {
    async fn leaves(&self, handle: &str, with: &[&str]) -> Answered {
        self.asks("DELETE", "/api/me", json!({ "handle": handle, "password": PASSWORD, "pageAccounts": with })).await
    }
}

impl World {
    /// Has the hub go on with every deletion as far as it can.
    async fn goes_on(&self) {
        self.kit.work.round("deletions").await;
        self.kit.work.settled().await;
    }

    /// All is done, and every hub had the time to see it.
    async fn finishes(&self) {
        self.kit.work.settled().await;
        self.later(KEPT);
        self.goes_on().await;
    }

    fn handles(&self) -> String {
        self.finds("SELECT group_concat(handle, ' ') FROM (SELECT handle FROM users ORDER BY handle)")
    }

    /// The accounts that are being deleted, with what is done of it.
    fn deletions(&self) -> Vec<String> {
        let mut find = self.db.prepare("SELECT handle || ' ' || step FROM account_deletions ORDER BY handle").unwrap();
        find.query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect()
    }

    fn file(&self, path: &str) -> std::path::PathBuf {
        self.kit.settings.data_dir.join(path)
    }

    /// What the areas are told from now on of accounts that end and are gone, by the account.
    fn news(&self) -> impl Fn() -> Vec<String> + use<> {
        let heard = Lines::default();
        let (ends, gone) = (Arc::clone(&heard), Arc::clone(&heard));
        self.kit.on(move |Deleting { account }: &Deleting| ends.lock().unwrap().push(format!("{account} ends")));
        self.kit.on(move |Deleted { account }: &Deleted| gone.lock().unwrap().push(format!("{account} is gone")));
        move || {
            let mut heard = heard.lock().unwrap().clone();
            heard.sort_unstable();
            heard
        }
    }
}

/// Something that an account has.
#[derive(Serialize, Deserialize)]
struct Thing;

impl Record for Thing {
    const KIND: &'static str = "thing";

    fn id(&self) -> &str {
        ""
    }
}

#[tokio::test]
async fn a_person_deletes_their_own_and_nothing_is_left_of_it() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    world.does(
        "INSERT INTO invites (id, hash, handle, made_by, created_at, expires_at, used_at, used_by) VALUES
           ('i1', 'h1', 'anna', NULL, '2026-12-01T00:00:00.000Z', '2026-12-08T00:00:00.000Z', '2026-12-02T00:00:00.000Z', '1'),
           ('i2', 'h2', NULL, '1', '2026-12-20T00:00:00.000Z', '2026-12-27T00:00:00.000Z', NULL, NULL);
         INSERT INTO share_log (owner_id, widget, change, at, said) VALUES ('2', 'songs', 'added', '2026-12-20T00:00:00.000Z', '{\"values\":{\"handle\":\"anna\"}}'), ('2', 'songs', 'added', '2026-12-20T00:00:00.000Z', '{\"values\":{\"handle\":\"carl\"}}');
         INSERT INTO widget_origins (owner_id, widget, kind, ref, author_name, author_id, at) VALUES ('2', 'songs', 'entry', 'e1', 'Anna A.', '1', '2026-12-20T00:00:00.000Z');",
    );
    for file in ["uploads/1/new.png", "publish/3/site.zip"] {
        std::fs::create_dir_all(world.file(file).parent().unwrap()).unwrap();
        std::fs::write(world.file(file), "x").unwrap();
    }
    world.kit.change("1", |own| Ok(own.put(&Thing)?)).await.unwrap();
    assert!(world.file("users/1/data.sqlite").exists());
    let (news, open) = (world.news(), world.kit.live.open().hearing(Topic::Page("3".into())));

    let left = anna.leaves(" Anna ", &["choir"]).await;
    assert_eq!((left.status, &left.body), (202, &json!({ "deleted": true })));
    assert_eq!(anna.cookies.lock().unwrap().len(), 0);
    world.kit.work.settled().await;
    assert_eq!((world.handles(), world.deletions()), ("berta carl".into(), vec!["anna mailed".to_owned(), "choir mailed".to_owned()]));
    assert_eq!(world.mails().await, ["Anna@example.org: Your Tilee account was deleted"]);
    assert_eq!(world.kit.live.hearing(&Topic::Page("3".into())), 0);
    drop(open);

    // The mark stays for a moment, for others with the same data.
    world.goes_on().await;
    assert_eq!(world.deletions().len(), 2);
    world.finishes().await;
    assert_eq!(world.deletions(), [""; 0]);
    assert_eq!(news(), ["1 ends", "1 is gone", "3 ends", "3 is gone"]);

    let invited: String = world.finds("SELECT group_concat(id || quote(handle) || quote(made_by) || quote(used_by) || (used_at IS NULL), ' ') FROM invites");
    assert_eq!(invited, "i1NULLNULLNULL0 i2NULLNULLNULL1");
    assert_eq!(world.finds::<String>("SELECT group_concat(said) FROM share_log"), r#"{"values":{"handle":"carl"}}"#);
    assert_eq!(world.finds::<String>("SELECT author_name || quote(author_id) FROM widget_origins"), "TileeNULL");
    for folder in ["users/1", "uploads/1", "publish/3"] {
        assert!(!world.file(folder).exists(), "{folder}");
    }
    let log = world.log();
    assert_eq!(log[0], "account.deleting account=@1 by=person with=@3");
    assert!(log.contains(&"account.deleted account=@anna".to_owned()) && log.iter().any(|line| line.starts_with("account.checkpoint so=")), "{log:?}");
    let retired = std::fs::read_to_string(world.file("retired-handles")).unwrap();
    assert!(retired.lines().count() == 2 && retired.lines().all(|line| line.len() == 64 + 1 + 24 && !line.contains("anna")), "{retired}");
    let bytes = std::fs::read(world.file("hub.sqlite")).unwrap();
    assert!(!bytes.windows(4).any(|word| word.eq_ignore_ascii_case(b"anna")), "not even in what the file has free");
}

#[tokio::test]
async fn it_is_theirs_alone_and_they_have_to_mean_it() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    let sure = |more: Value| {
        let mut body = json!({ "handle": "anna", "password": PASSWORD, "pageAccounts": ["choir"] });
        body.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        body
    };
    for (body, status, code) in [
        (json!(null), 400, "handle_mismatch"),
        (sure(json!({ "handle": "berta" })), 400, "handle_mismatch"),
        (sure(json!({ "handle": 1 })), 400, "handle_mismatch"),
        (sure(json!({ "pageAccounts": "choir" })), 400, "invalid_body"),
        (sure(json!({ "password": "not the password" })), 401, "bad_credentials"),
        (sure(json!({ "pageAccounts": [] })), 409, "last_manager"),
        (sure(json!({ "pageAccounts": ["choir", "club"] })), 409, "last_manager"),
    ] {
        let refused = anna.asks("DELETE", "/api/me", body.clone()).await;
        assert_eq!((refused.status, refused.code()), (status, code), "{body}");
        if code == "last_manager" {
            assert_eq!(refused.body["pageAccounts"], json!(["choir"]));
        }
    }
    let administrator = world.browser_of("berta").leaves("berta", &[]).await;
    assert_eq!((administrator.status, administrator.code()), (409, "administrator"));
    anna.acts_for("choir").await;
    assert_eq!(anna.leaves("anna", &["choir"]).await.code(), "acting_as_page");
    assert_eq!(world.browser().leaves("anna", &[]).await.status, 401);
    assert_eq!(world.deletions(), [""; 0]);
}

#[tokio::test]
async fn a_page_account_is_deleted_by_its_owner_once_they_are_alone_with_it() {
    let world = World::new().await;
    let (anna, berta) = (world.browser_of("anna"), world.browser_of("berta"));
    let deletes = async |who: &Browser, handle: &str, typed: &str| {
        let answered = who.asks("DELETE", &format!("/api/page-accounts/{handle}"), json!({ "handle": typed, "password": PASSWORD })).await;
        (answered.status, answered.code().to_owned())
    };
    assert_eq!(deletes(&berta, "choir", "choir").await, (404, "unknown_page_account".into()));
    world.does("INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('3', '2', '2026-12-02T00:00:00.000Z')");
    assert_eq!(deletes(&berta, "choir", "choir").await, (403, "not_owner".into()));
    assert_eq!(deletes(&anna, "choir", "choir").await, (409, "other_managers".into()));
    world.does("DELETE FROM page_managers WHERE manager_id = '2'");
    assert_eq!(deletes(&anna, "choir", "anna").await, (400, "handle_mismatch".into()));
    anna.acts_for("choir").await;
    assert_eq!(deletes(&anna, "choir", "choir").await, (409, "acting_as_page".into()));
    anna.acts_for_themselves().await;
    assert_eq!(deletes(&anna, "choir", "Choir").await, (202, String::new()));
    assert_eq!(deletes(&anna, "choir", "choir").await, (404, "unknown_page_account".into()));
    world.finishes().await;
    assert_eq!((world.handles(), world.mails().await), ("anna berta carl".into(), vec![]));
}

/// A hub may end after any step, also one that did them in more parts.
#[tokio::test]
async fn it_goes_on_wherever_a_hub_stopped() {
    for step in ["marked", "logout", "tokens", "remove", "database", "disk", "memory", "workspace", "mailed"] {
        let world = World::new().await;
        world.does(&format!(
            "INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at, mail_to, language) VALUES
               ('4', 'carl', 'person', 'byo', 'admin', '2026-12-24T07:59:00.000Z', '{step}', '2026-12-24T07:59:00.000Z', 'carl@example.org', 'de')"
        ));
        let is_erased = ["database", "disk", "memory", "workspace", "mailed"].contains(&step);
        if is_erased {
            world.does("DELETE FROM users WHERE id = '4'");
        }
        let world = world.again(&[]).await;
        world.finishes().await;
        assert_eq!((world.handles(), world.deletions()), ("anna berta choir".into(), vec![]), "{step}");
        let told = world.letters().await;
        assert_eq!(told.len(), usize::from(step != "mailed"), "{step}");
        for mail in told {
            assert_eq!(mail.subject, "Dein Konto bei Tilee wurde gelöscht");
            assert!(mail.text.contains("von der Person gelöscht, die Tilee betreibt") && mail.text.contains("Dein eigener Arbeitsbereich ist getrennt."), "{}", mail.text);
        }
    }
}

#[tokio::test]
async fn one_hub_of_several_works_on_it() {
    let world = World::new().await;
    world.is_being_deleted("4");
    world.does("UPDATE account_deletions SET lease_owner = 'another', lease_until = 1798099230123");
    let news = world.news();
    world.goes_on().await;
    assert_eq!((&world.deletions()[..], &news()[..]), (&["carl marked".to_owned()][..], &["4 ends".to_owned()][..]));
    // The other one goes on.
    world.does("UPDATE account_deletions SET step = 'memory'; DELETE FROM users WHERE id = '4'");
    world.goes_on().await;
    assert_eq!((&world.deletions()[..], &news()[..]), (&["carl memory".to_owned()][..], &["4 ends".to_owned(), "4 is gone".to_owned()][..]));
    // It says nothing any more.
    world.later(Duration::from_secs(30));
    world.goes_on().await;
    assert_eq!(world.deletions(), ["carl mailed"]);
    world.finishes().await;
    assert_eq!((world.deletions().len(), news().len()), (0, 2));
}

#[tokio::test]
async fn an_account_that_a_backup_brings_back_is_deleted_again() {
    let world = World::new().await;
    world.has_address("4", "carl@example.org");
    world.is_being_deleted("4");
    world.does("UPDATE account_deletions SET by_whom = 'admin'");
    let anna = world.browser_of("anna");
    assert_eq!(anna.leaves("anna", &["choir"]).await.status, 202);
    world.finishes().await;
    world.mails().await;
    // The database is of a day before that. An account that was made since then has the handle by right.
    world.does(
        "DELETE FROM retired_handles;
         INSERT INTO users (id, handle, name, password, created_at, kind, workspace_mode) VALUES
           ('1', 'anna', 'Anna A.', '', '2026-12-01T00:00:00.000Z', 'person', 'hub'), ('4', 'choir', 'Choir', '', '2026-12-25T00:00:00.000Z', 'person', 'hub');
         INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES ('1', 'anna@example.org', 'Anna@example.org', '2026-12-01T00:00:00.000Z');",
    );
    let file = std::fs::read_to_string(world.file("retired-handles")).unwrap();
    std::fs::write(world.file("retired-handles"), format!("nothing\n{file}{} 2026-12-24T08:00:00.123Z\n", "x".repeat(64))).unwrap();
    let world = world.again(&[]).await;
    assert_eq!(world.said_at_start("account.restored").len(), 1);
    world.finishes().await;
    assert_eq!((world.handles(), world.mails().await), ("berta choir".into(), vec![]));
    let handles = |file: &str| file.lines().map(|line| line.split_once(' ').unwrap().0.to_owned()).collect::<Vec<_>>();
    assert_eq!(handles(&std::fs::read_to_string(world.file("retired-handles")).unwrap()), handles(&file));
}

#[tokio::test]
async fn whoever_reads_the_database_holds_up_only_what_is_wiped() {
    let world = World::new().await;
    world.does("BEGIN");
    world.handles();
    assert_eq!(world.browser_of("anna").leaves("anna", &["choir"]).await.status, 202);
    world.finishes().await;
    let marks = world.kit.look_at_all(|everyone| Ok(everyone.deletions()?.len())).await.unwrap();
    assert_eq!(marks, 0);
    let wiped = async |world: &World| {
        let mut said = BTreeMap::new();
        for _ in 0..1000 {
            for line in world.log().iter().filter(|line| line.starts_with("account.checkpoint")) {
                *said.entry(line.split(' ').next().unwrap().to_owned()).or_insert(0) += 1;
            }
            if !said.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        said
    };
    assert_eq!(wiped(&world).await, [("account.checkpoint-held".to_owned(), 1)].into());
    world.does("COMMIT");
    // The next one does it.
    world.is_being_deleted("4");
    world.goes_on().await;
    world.finishes().await;
    assert_eq!(wiped(&world).await, [("account.checkpoint".to_owned(), 1)].into());
}

#[tokio::test]
async fn what_ended_is_forgotten_at_the_start_and_every_day() {
    let world = World::new().await;
    let ends = "INSERT INTO retired_handles (hash, retired_at) VALUES ('old', '2025-12-24T00:00:00.000Z'), ('new', '2026-01-02T00:00:00.000Z');
                INSERT INTO password_resets (hash, user_id, created_at, expires_at) VALUES ('link', '1', '2026-12-20T00:00:00.000Z', '2026-12-21T00:00:00.000Z')";
    world.does(ends);
    let left = |world: &World| (world.finds::<Option<String>>("SELECT group_concat(hash) FROM retired_handles"), world.finds::<i64>("SELECT count(*) FROM password_resets"));
    let again = world.again(&[]).await;
    again.kit.work.settled().await;
    assert_eq!(left(&again), (Some("new".into()), 0));
    again.later(Duration::from_secs(10 * 24 * 60 * 60));
    assert!(again.kit.work.round("ended").await);
    assert_eq!(left(&again), (None, 0));
}
