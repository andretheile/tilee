use tilee_storage::{Address, Back, Moved, Time, WorkspaceMode};

use crate::store::ways_in::{self, Identity, PasswordSet, SignedOut, WithoutPassword};
use crate::store::{Outcome, Refusal};

use super::joining::{address, identity};
use super::{DAY, NOW, Server, later};

impl Server {
    fn password(&self, person: &'static str) -> Option<String> {
        self.now(|everyone| ways_in::password(everyone, person))
    }

    fn sets_password(&self, person: &'static str) -> Option<PasswordSet> {
        self.now(|everyone| ways_in::set_password(everyone, person, "a hash"))
    }

    pub fn starts_reset(&self, person: &'static str, code: &'static str) -> bool {
        self.now(move |everyone| ways_in::start_reset(everyone, person, code))
    }

    pub fn sets_address(&self, person: &'static str, to: &'static str) -> Outcome<Option<Address>> {
        self.now(move |everyone| ways_in::set_address(everyone, person, &address(to)))
    }

    /// The identity a person has then, and whether it is new.
    fn adds_identity(&self, person: &'static str, id: &'static str, provider: &'static str, subject: &'static str) -> Outcome<(Identity, bool)> {
        let is_new = self.now(move |everyone| ways_in::add_identity(everyone, person, &identity(id, provider, subject)))?;
        Ok((self.now(move |everyone| ways_in::find_identity(everyone, "issuer", subject)).unwrap(), is_new))
    }

    /// Gives a person one of everything that lets somebody, or something, act for them.
    fn lets_in(&self, person: &'static str) {
        for sql in [
            "INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('session of ' || ?1, ?1, '2026-12-24T00:00:00.000Z', '2026-12-24T00:00:00.000Z')",
            "INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES (?1, ?1, ?1, '', '', '', '')",
            "INSERT INTO channel_links (user_id, channel, since) VALUES (?1, 'device', '')",
            "INSERT INTO device_waits (user_id, key, began_at, told) VALUES (?1, 'k', 0, 0)",
            "INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, rp_id, origin, name, device_type, created_at) VALUES (?1, ?1, ?1, x'', -7, '', '', '', '', '')",
            "INSERT INTO connectors (id, user_id, name, hash, created_at, first_used_at) VALUES (?1, ?1, '', ?1, '', '')",
            "INSERT INTO oauth_grants (id, user_id, client_id, client_name, redirect_host, scope, rotates, created_at) VALUES (?1, ?1, '', '', '', '', 0, 0)",
            "INSERT INTO oauth_codes (hash, user_id, client_id, client_name, redirect_uri, redirect_host, challenge, scope, rotates, expires_at) VALUES (?1, ?1, '', '', '', '', '', '', 0, 0)",
        ] {
            self.does(sql, &[person]);
        }
        self.gives_token(person, &format!("token of {person}"), true);
        self.now(move |everyone| ways_in::start_reset(everyone, person, &format!("link for {person}")));
        self.adds_identity(person, person, "example", person).unwrap();
    }

    /// Where a person's board is.
    fn mode(&self, person: &'static str) -> WorkspaceMode {
        self.now(|everyone| everyone.account(person)).unwrap().workspace_mode
    }

    /// How many of each are left.
    fn left(&self, person: &str) -> Vec<i64> {
        let kinds = [
            "sessions",
            "devices",
            "channel_links",
            "device_waits",
            "passkeys",
            "(SELECT * FROM connectors WHERE hash IS NOT NULL)",
            "oauth_grants",
            "oauth_codes",
            "workspace_tokens",
            "(SELECT * FROM password_resets WHERE used_at IS NULL)",
            "account_identities",
        ];
        kinds.iter().map(|kind| self.finds(&format!("SELECT COUNT(*) FROM {kind} WHERE user_id = '{person}'"))).collect()
    }

    /// Whose password a link sets anew.
    pub fn resets(&self, now: Time, code: &'static str) -> Option<String> {
        self.at(now, move |everyone| ways_in::reset(everyone, code))
    }

    fn finishes_reset(&self, code: &'static str, password: &'static str) -> Option<PasswordSet> {
        self.now(move |everyone| ways_in::finish_reset(everyone, code, password))
    }
}

#[test]
fn a_new_password_ends_every_other_way_in() {
    let server = Server::with_people();
    for person in ["1", "2"] {
        server.does("UPDATE users SET workspace_mode = 'byo' WHERE id = ?", &[person]);
        server.lets_in(person);
        assert_eq!(server.left(person), [1; 11]);
    }
    let back = Some(Moved { from: WorkspaceMode::Byo, to: WorkspaceMode::Hub, back: Some(Back::Taken) });
    let set = server.sets_password("1").unwrap();
    // The person's own workspace is out too, so the board is the hub's again.
    assert_eq!((server.mode("1"), set.passkeys_removed, set.identities_removed), (WorkspaceMode::Hub, 1, 1));
    assert_eq!(set.moved, back);
    assert_eq!((server.left("1"), server.left("2")), (vec![0; 11], vec![1; 11]));
    assert_eq!(server.password("1").as_deref(), Some("a hash"));

    // By a link it is the same.
    assert_eq!(server.finishes_reset("link for 2", "another").unwrap().moved, back);
    assert_eq!(server.left("2"), [0; 11]);
}

#[test]
fn a_workspace_that_the_server_made_stays_when_its_person_gets_a_new_password() {
    let server = Server::with_people();
    server.does("UPDATE users SET workspace_mode = 'provisioned' WHERE id = ?", &["1"]);
    server.gives_token("1", "t", false);
    let set = server.sets_password("1").unwrap();
    assert_eq!((server.mode("1"), set.moved), (WorkspaceMode::Provisioned, None));
    assert_eq!(server.finds::<String>("SELECT hash FROM workspace_tokens"), "t");
}

#[test]
fn only_a_person_has_a_password() {
    let server = Server::with_people();
    assert_eq!(server.password("1").as_deref(), Some(""));
    for account in ["3", "4"] {
        assert_eq!((server.password(account), server.sets_password(account).is_some(), server.starts_reset(account, "c")), (None, false, false), "{account}");
    }
}

#[test]
fn a_link_for_a_new_password_can_be_used_once_within_a_day() {
    let server = Server::with_people();
    assert!(server.starts_reset("1", "a") && server.starts_reset("1", "b"));
    let anna = Some("1".to_owned());
    assert_eq!((server.resets(NOW, "a"), server.resets(NOW, "b")), (None, anna.clone()));
    assert_eq!((server.resets(later(DAY - 1), "b"), server.resets(later(DAY), "b")), (anna, None));
    let finishes = |code, password| server.finishes_reset(code, password).is_some();
    assert_eq!((finishes("a", "first"), finishes("b", "second"), finishes("b", "third")), (false, true, false));
    assert_eq!(server.password("1").as_deref(), Some("second"));
    server.forgets_ended(NOW);
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM password_resets"), 0);
}

#[test]
fn an_address_is_one_persons() {
    let server = Server::with_people();
    let of = |account: &'static str| server.now(|everyone| everyone.address(account)).map(|address| (address.lookup, address.display));
    let at = |address: &'static str| server.now(|everyone| ways_in::person_at(everyone, address));
    assert!(server.sets_address("1", "a@example.org").unwrap().is_none());
    assert_eq!(of("1"), Some(("a@example.org".into(), "A@EXAMPLE.ORG".into())));
    let refused = |person, to| server.sets_address(person, to).err();
    assert_eq!((refused("2", "a@example.org"), refused("3", "c@example.org")), (Some(Refusal::AddressTaken), Some(Refusal::NotAPerson)));
    assert_eq!(server.sets_address("1", "b@example.org").unwrap().unwrap().lookup, "a@example.org");
    assert_eq!((at("a@example.org"), at("b@example.org")), (None, Some("1".into())));
}

#[test]
fn a_person_has_one_identity_of_each_provider() {
    let server = Server::with_people();
    let adds = |person, id, provider, subject| server.adds_identity(person, id, provider, subject).map(|(identity, is_new)| (identity.id, is_new));
    assert_eq!(adds("1", "a", "example", "anna"), Ok(("a".into(), true)));
    assert_eq!(adds("1", "b", "example", "anna"), Ok(("a".into(), false)));
    assert_eq!((adds("2", "b", "example", "anna"), adds("1", "b", "example", "else")), (Err(Refusal::IdentityTaken), Err(Refusal::ProviderTaken)));
    assert_eq!(adds("1", "b", "other", "else"), Ok(("b".into(), true)));

    let known = || server.now(|everyone| ways_in::find_identity(everyone, "issuer", "anna")).unwrap();
    assert_eq!((known().user_id, known().created_at, known().last_used_at), ("1".into(), NOW.to_string(), None));
    server.now(|everyone| ways_in::used_identity(everyone, "a"));
    assert_eq!(known().last_used_at, Some(NOW.to_string()));
    let remove = |person: &'static str| server.now(|everyone| ways_in::remove_identity(everyone, person, "a"));
    assert_eq!((remove("2"), remove("1"), remove("1")), (false, true, false));
    let left = server.now(|everyone| ways_in::identities(everyone, "1"));
    assert_eq!(left.iter().map(|identity| &*identity.id).collect::<Vec<_>>(), ["b"]);

    server.sets_password("2");
    let without = server.now(ways_in::without_password);
    assert_eq!(without, [WithoutPassword { person: "1".into(), identities: vec![("other".into(), "issuer".into())] }]);
}

#[test]
fn everyone_can_be_signed_out_at_once() {
    let server = Server::with_people();
    server.lets_in("1");
    server.lets_in("2");
    let ended = server.now(ways_in::sign_out_everyone);
    assert_eq!(ended, SignedOut { sessions: 2, devices: 2, resets: 2, apps: 2, connectors: 2 });
    let left = server.left("1");
    assert_eq!(left, server.left("2"));
    // The passkeys, the identities and the workspaces' tokens are left, with which people sign in again.
    assert_eq!((left[0], left[1], left[4], left[8], left[10]), (0, 0, 1, 1, 1));
}
