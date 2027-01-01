//! What an operator does about accounts with a command on the server itself.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tilee_kit::Suspended;
use tilee_stand_ins::Fault;

use crate::device::ORIGIN;
use crate::world::{NO_MAIL, PASSWORD, World};

impl World {
    /// Gives a command that is to be done, and has the lines that it prints, or else what it says.
    async fn does_admin(&self, words: &[&str]) -> String {
        let (code, out, said) = self.admin(words).await;
        assert_eq!(code, 0, "{words:?}: {said}");
        if out.is_empty() { said } else { out.join("\n") }
    }

    fn has_passkeys(&self, passkeys: &[(&str, &str, &str, i64, &str)]) {
        for (id, account, name, algorithm, host) in passkeys {
            let add = "INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, rp_id, origin, name, device_type, created_at)
                       VALUES (?1, ?2, ?1, x'00', ?4, ?5, 'https://' || ?5, ?3, 'singleDevice', '2026-12-01T00:00:00.000Z')";
            self.db.execute(add, rusqlite::params![id, account, name, algorithm, host]).unwrap();
        }
    }
}

#[tokio::test]
async fn it_lists_the_accounts() {
    let world = World::new().await;
    world.does(
        "INSERT INTO workspace_tokens (user_id, hash, created_at) VALUES ('4', 'token', '2026-12-01T00:00:00.000Z');
         INSERT INTO workspace_state (user_id, last_seen_at) VALUES ('4', '2026-12-03T00:00:00.000Z');
         UPDATE users SET suspended_at = '2026-12-03T00:00:00.000Z' WHERE id = '1'",
    );
    world.is_being_deleted("4");
    let all = "\
HANDLE  NAME                                  TOKEN  RUNNER LAST SEEN      CREATED               NUMBER
anna    Anna A. [suspended]                   no     never                 2026-12-01 00:00:00Z  1
berta   Berta                                 no     never                 2026-12-01 00:00:00Z  2
carl    Carl [being deleted]                  yes    2026-12-03 00:00:00Z  2026-12-01 00:00:00Z  4
choir   The choir [page account] [suspended]  no     never                 2026-12-01 00:00:00Z  3";
    assert_eq!(world.does_admin(&["users"]).await, all);
    let of = |handle: &str, name: &str, is: &str, state: &str, seen: Value| json!({ "handle": handle, "name": name, "is": is, "state": state, "seen": seen });
    let for_a_program = json!([
        of("anna", "Anna A.", "person", "suspended", Value::Null),
        of("berta", "Berta", "person", "active", Value::Null),
        of("carl", "Carl", "person", "deleting", json!("2026-12-03T00:00:00.000Z")),
        of("choir", "The choir", "page", "suspended", Value::Null),
    ]);
    assert_eq!(serde_json::from_str::<Value>(&world.does_admin(&["users", "--json"]).await).unwrap(), for_a_program);
    assert_eq!(world.admin(&["users", "anna"]).await.0, 2);
    world.does("DELETE FROM account_deletions; DELETE FROM users");
    assert_eq!(world.does_admin(&["users", "--json"]).await, "[]");
    assert_eq!(world.does_admin(&["users"]).await, "No users yet. Create an invite with: invite");
}

#[tokio::test]
async fn a_link_for_a_new_password_is_in_the_place_of_the_earlier_one() {
    let world = World::new().await;
    let link = async || {
        let (code, out, said) = world.admin(&["reset-password", "@Anna"]).await;
        assert_eq!((code, out.len(), &*said), (0, 1, "One-time link for \"anna\" to set a new password, valid for 24 hours. Earlier links stop working."));
        out[0].strip_prefix(&format!("{ORIGIN}/reset/")).unwrap().to_owned()
    };
    let (first, second) = (link().await, link().await);
    let browser = world.browser();
    let valid = async |code: &str| browser.sees(&format!("/api/password-resets/{code}")).await["valid"] == true;
    assert_eq!((valid(&first).await, valid(&second).await), (false, true));
    world.later(Duration::from_secs(24 * 60 * 60 - 1));
    assert!(valid(&second).await);
    let set = browser.asks("POST", &format!("/api/password-resets/{second}"), json!({ "password": "a completely new one" })).await;
    assert_eq!((set.status, browser.who().await.as_deref()), (200, Some("anna")));

    for (handle, why) in [("nobody", "there is no user \"nobody\""), ("choir", "\"choir\" is a page account: it has no password, and nobody signs in to it")] {
        assert_eq!(world.admin(&["reset-password", handle]).await, (1, vec![], format!("Failed: {why}")));
    }
}

#[tokio::test]
async fn an_account_is_suspended_until_that_is_lifted() {
    let world = World::new().await;
    let anna = world.browser_of("anna");
    assert!(world.does_admin(&["suspend", "anna"]).await.starts_with("Suspended \"anna\": it cannot sign in,"));
    assert_eq!(world.does_admin(&["suspend", "anna"]).await, "\"anna\" was suspended already.");
    assert_eq!((anna.who().await, world.browser().signs_in_as("anna", PASSWORD).await.code().to_owned()), (None, "account_suspended".to_owned()));
    assert_eq!(world.does_admin(&["unsuspend", "anna"]).await, "Lifted the suspension of \"anna\": everything is as it was before.");
    assert_eq!(world.does_admin(&["unsuspend", "anna"]).await, "\"anna\" is not suspended.");
    assert_eq!((anna.who().await, world.browser().signs_in_as("anna", PASSWORD).await.status), (None, 200));
    for command in ["suspend", "unsuspend"] {
        assert_eq!((world.admin(&[command, "nobody"]).await.0, world.admin(&[command, "anna", "berta"]).await.0), (1, 2));
    }
}

#[tokio::test]
async fn everybody_is_signed_out_after_an_old_backup_was_restored() {
    let world = World::new().await;
    world.does(
        "INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES
           ('d1', '1', 'https://push.example/1', '', '', 'Phone', '2026-12-01T00:00:00.000Z'), ('d2', '2', 'https://push.example/2', '', '', 'Phone', '2026-12-01T00:00:00.000Z');
         INSERT INTO password_resets (hash, user_id, created_at, expires_at) VALUES ('r', '1', '2026-12-24T07:00:00.000Z', '2026-12-25T07:00:00.000Z');
         INSERT INTO connectors (id, user_id, name, hash, created_at) VALUES ('c1', '1', 'one', 'h', '2026-12-01T00:00:00.000Z'), ('c2', '1', 'two', NULL, '2026-12-01T00:00:00.000Z');
         INSERT INTO workspace_tokens (user_id, hash, created_at) VALUES ('4', 'token', '2026-12-01T00:00:00.000Z')",
    );
    let said = world.does_admin(&["sign-out-everyone"]).await;
    let ended = "Signed everyone out: ended 3 sessions, the notifications of 2 devices, 1 link for a new password, the access of 0 apps and the tokens of 1 connector. ";
    assert!(said.starts_with(ended), "{said}");
    for handle in ["anna", "berta", "carl"] {
        assert_eq!(world.browser_of(handle).who().await, None);
    }
    assert_eq!(world.finds::<i64>("SELECT COUNT(*) FROM workspace_tokens"), 1);
    assert_eq!(world.admin(&["sign-out-everyone", "anna"]).await.0, 2);
}

#[tokio::test]
async fn an_address_is_removed() {
    let world = World::new().await;
    assert!(world.does_admin(&["remove-address", "anna"]).await.starts_with("Removed the e-mail address of \"anna\"."));
    assert_eq!(world.does_admin(&["remove-address", "anna"]).await, "\"anna\" has no e-mail address; nothing to remove.");
    let by_address = world.browser().signs_in_as("anna@example.org", PASSWORD).await.status;
    assert_eq!((by_address, world.browser().signs_in_as("anna", PASSWORD).await.status), (401, 200));
}

#[tokio::test]
async fn passkeys_are_listed_with_whether_they_sign_in() {
    let world = World::new().await;
    assert_eq!(world.does_admin(&["passkeys"]).await, "No account has a passkey.");
    assert_eq!(world.does_admin(&["passkeys", "anna"]).await, "\"anna\" has no passkey.");
    let here = "tilee.example";
    world.has_passkeys(&[("pk_1", "1", "Phone", -7, here), ("pk_2", "1", "Laptop", -257, here), ("pk_3", "1", "Key", -8, "old.example"), ("pk_4", "2", "Phone", -999, here)]);
    world.does("UPDATE passkeys SET last_used_at = '2026-12-02T00:00:00.000Z', backed_up = 1 WHERE id = 'pk_2'");
    let all = "anna  3 passkeys  last used 2026-12-02 00:00:00Z\nberta  1 passkey  last used never\n\
               made for old.example, not tilee.example: 1 passkey of 1 account, which no longer sign in";
    assert_eq!(world.does_admin(&["passkeys"]).await, all);
    let own = "\
ID    NAME    MADE                  LAST USED             FOR            ALGORITHM  SYNCED  SIGNS IN
pk_1  Phone   2026-12-01 00:00:00Z  never                 tilee.example  ES256      no      yes
pk_2  Laptop  2026-12-01 00:00:00Z  2026-12-02 00:00:00Z  tilee.example  RS256      yes     no: RS256 is not in PASSKEY_ALGORITHMS
pk_3  Key     2026-12-01 00:00:00Z  never                 old.example    EdDSA      no      no: made for old.example";
    assert_eq!(world.does_admin(&["passkeys", "anna"]).await, own);
    assert!(world.does_admin(&["passkeys", "berta"]).await.ends_with("COSE -999  no      no: COSE -999 is not in PASSKEY_ALGORITHMS"));
    let off = world.again(&[("PASSKEYS", "off")]).await;
    let (_, out, said) = off.admin(&["passkeys", "anna"]).await;
    assert!(out[1].ends_with("  no: passkeys are off") && said.starts_with("Passkeys are off on this server"), "{out:?} {said}");
}

#[tokio::test]
async fn passkeys_are_removed_and_the_person_hears_of_it() {
    let world = World::new().await;
    let (one, two, here) = ("pk_0123456789abcde-", "pk_0123456789abcde_", "tilee.example");
    let removes = async |world: &World, words: &[&str]| {
        world.has_passkeys(&[(one, "1", "Phone", -7, here), (two, "1", "Laptop", -7, here), ("pk", "2", "Phone", -7, here)]);
        let (code, out, said) = world.admin(&[&["remove-passkeys"], words].concat()).await;
        assert_eq!((code, out.len()), (0, 1), "{said}");
        world.does("DELETE FROM passkeys");
        (out[0].clone(), said.lines().last().unwrap().to_owned())
    };
    assert_eq!(removes(&world, &["anna", one]).await, (format!("Removed the passkey {one} of \"anna\"."), "Told A•••@example.org by mail.".into()));
    assert_eq!(world.mails().await, ["Anna@example.org: A passkey was removed from your Tilee account"]);
    let both = "Removed 2 passkeys of \"anna\". The account signs in with its password.";
    assert_eq!(removes(&world, &["anna"]).await, (both.into(), "Told A•••@example.org by mail.".into()));
    assert_eq!(world.mails().await, ["Anna@example.org: The passkeys of your Tilee account were removed"]);
    assert!(world.browser_of("anna").who().await.is_some(), "her sessions stay");

    world.relay().fail(Fault::Rcpt);
    assert_eq!(removes(&world, &["anna"]).await.1, "The mail to A•••@example.org was not sent (the rcpt step failed): tell the person yourself.");
    assert_eq!(removes(&world, &["berta"]).await.1, "\"berta\" has no e-mail address: tell the person yourself.");
    let without_mail = world.again(&NO_MAIL).await;
    assert_eq!(removes(&without_mail, &["anna"]).await.1, "Mail is not set up on this hub: tell the person yourself.");
    world.does("UPDATE users SET suspended_at = '2026-12-03T00:00:00.000Z' WHERE id = '1'");
    assert_eq!(removes(&world, &["anna"]).await.1, "\"anna\" is suspended, and a suspended account gets no mail.");
    assert_eq!(world.mails().await, [""; 0]);

    assert_eq!(world.does_admin(&["remove-passkeys", "anna"]).await, "\"anna\" has no passkey; nothing to remove.");
    for (words, code, says) in [
        (&["anna", one][..], 1, "Failed: \"anna\" has no passkey pk_0123456789abcde-"),
        (&["anna", "pk_1"], 2, "a passkey's id is pk_ and 16 characters"),
        (&["nobody"], 1, "Failed: there is no user \"nobody\""),
        (&[], 2, "it is given as"),
    ] {
        let (failed, _, said) = world.admin(&[&["remove-passkeys"], words].concat()).await;
        assert!(failed == code && said.starts_with(says), "{words:?}: {said}");
    }
}

#[tokio::test]
async fn a_page_account_is_made_or_gets_another_manager() {
    let world = World::with(&[("MAX_PAGE_ACCOUNTS", "2")]).await;
    let (code, out, said) = world.admin(&["page-account", "Club", "--manager", "anna", "--name", "The Club"]).await;
    let made = "Created the page account \"club\" (The Club), managed by \"anna\". It has no password: anna switches into it in Settings, Page accounts.\n\
                Give it a workspace like any account: scripts/add-workspace club";
    assert_eq!((code, out, &*said), (0, vec!["club".to_owned()], made));
    let gives = async |words: &[&str]| world.admin(&[&["page-account"], words].concat()).await;
    assert_eq!(gives(&["club", "--manager", "berta"]).await, (0, vec![], "\"berta\" now manages the page account \"club\".".into()));
    assert_eq!(gives(&["club", "--manager", "berta"]).await.2, "\"berta\" manages \"club\" already.");
    let accounts = world.browser_of("berta").sees("/api/page-accounts").await["accounts"].clone();
    assert_eq!((&accounts[0]["name"], &accounts[0]["owner"]), (&json!("The Club"), &json!("anna")));

    let inventory = json!({ "workspaces": [{ "handle": "pia" }] });
    let machine =
        "INSERT INTO provisioners (machine, token_hash, created_at, inventory, reported_at) VALUES ('main', 'h', '2026-12-01T00:00:00.000Z', ?, '2026-12-24T07:00:00.000Z')";
    world.db.execute(machine, [inventory.to_string()]).unwrap();
    for (words, code, says) in [
        (&["other", "--manager", "anna"][..], 1, "Failed: \"anna\" manages 2 page accounts already (MAX_PAGE_ACCOUNTS)"),
        (&["carl", "--manager", "berta"], 1, "Failed: \"carl\" is a person's account, not a page account"),
        (&["other", "--manager", "club"], 1, "Failed: there is no person \"club\" (a manager signs in, so it cannot be a page account)"),
        (&["help", "--manager", "berta"], 1, "Failed: \"help\" is reserved"),
        (&["pia", "--manager", "berta"], 1, "Failed: the handle \"pia\" is taken: the provisioner of the machine \"main\" lists a workspace of that name"),
        (&["other"], 2, "it needs a manager: --manager <user>"),
        (&["--manager", "berta"], 2, "it is given as"),
        (&["other", "--manager", "berta", "--name", "@home"], 2, "--name: the name may not contain"),
    ] {
        let (failed, _, said) = gives(words).await;
        assert!(failed == code && said.starts_with(says), "{words:?}: {said}");
    }
    assert_eq!(gives(&["pia", "--take-listed", "--manager", "berta"]).await.1, ["pia"]);
}

#[tokio::test]
async fn an_account_is_deleted_once_its_handle_is_typed_again() {
    let world = World::new().await;
    world.does("UPDATE users SET workspace_mode = 'provisioned' WHERE id = '1'");
    let both = ["delete-account", "anna", "--with-page-accounts"];
    let warns = "This deletes the account \"anna\" and its page accounts choir and everything in them, for good. Type the username again to go on:";
    for (words, answer, says) in [
        (&both[..2], "", "Refused: \"anna\" is the last manager of the page accounts choir, which would be deleted with it. Give --with-page-accounts to delete them too, or give them another manager first.".to_owned()),
        (&both, "ana\n", format!("{warns}\nThe username doesn’t match. Nothing was deleted.")),
        (&["delete-account", "berta"], "", "Refused: \"berta\" is named in ADMINS. Take it out of ADMINS and restart the hub first.".to_owned()),
        (&["delete-account", "nobody"], "", "Failed: there is no account \"nobody\"".to_owned()),
    ] {
        assert_eq!(world.admin_answers(words, answer).await, (1, vec![], says));
    }
    assert_eq!(world.finds::<i64>("SELECT COUNT(*) FROM account_deletions"), 0);

    let hub = async {
        while world.finds::<i64>("SELECT COUNT(*) FROM account_deletions") == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(world.does_admin(&["users"]).await.contains("Anna A. [being deleted]"));
        world.kit.work.round("deletions").await;
    };
    let ((code, out, said), ()) = tokio::join!(world.admin_answers(&both, " Anna \n"), hub);
    let marked = "Marked \"anna\", \"choir\" as being deleted: nobody signs in to it any more, and its place in MAX_ACCOUNTS is free; a workspace the server made for \
                  \"anna\" keeps its place in MAX_WORKSPACES until it is removed.";
    let deleted = "Deleted \"anna\", \"choir\". A workspace the server made is removed by the provisioner, or waits for you in the administrators' list (Settings, Accounts).";
    assert_eq!((code, &out[..], &*said), (0, &[marked.to_owned(), deleted.to_owned()][..], warns));
    let [mail] = &world.letters().await[..] else { panic!("one mail") };
    assert!(mail.text.contains("The person who runs Tilee deleted your account"), "{}", mail.text);
    assert_eq!(world.finds::<String>("SELECT group_concat(handle, ' ') FROM users"), "berta carl");
}

#[tokio::test]
async fn the_hub_tells_its_areas_once_of_whom_a_command_suspended() {
    let world = World::new().await;
    world.does_admin(&["suspend", "carl"]).await;
    // It starts after that, and nothing in it knows of carl yet.
    world.kit.clock.move_by(1);
    let world = world.again(&[]).await;
    let told = Arc::new(Mutex::new(Vec::new()));
    let tells = Arc::clone(&told);
    world.kit.on(move |Suspended { account }: &Suspended| tells.lock().unwrap().push(account.to_string()));
    let sees = async || {
        world.kit.work.round("suspensions").await;
        std::mem::take(&mut *told.lock().unwrap())
    };
    assert_eq!(sees().await, [""; 0]);

    // Two in one moment, between which it looks.
    world.does_admin(&["suspend", "berta"]).await;
    assert_eq!((sees().await, sees().await), (vec!["2".to_owned()], vec![]));
    world.does_admin(&["suspend", "anna"]).await;
    assert_eq!((sees().await, sees().await), (vec!["1".to_owned()], vec![]));

    world.kit.clock.move_by(1);
    world.does_admin(&["unsuspend", "anna"]).await;
    assert_eq!(sees().await, [""; 0]);
    world.does_admin(&["suspend", "anna"]).await;
    assert_eq!((sees().await, sees().await), (vec!["1".to_owned()], vec![]));
}
