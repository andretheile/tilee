use tilee_storage::{Kind, Named, Places, Profile, State, Time, WorkspaceMode};

use super::{DAY, HOUR, NOW, Server, later};
use crate::store::joining::{self, HeldBack, InvitationState, Limit, Limits, NewAddress, NewIdentity, NewInvitation, NewPerson, NewWorkspace};
use crate::store::{Outcome, Refusal, ways_in};

/// A person who signs in with a password alone.
pub fn person(id: &str, handle: &str) -> NewPerson {
    NewPerson {
        id: id.into(),
        handle: handle.into(),
        name: handle.to_uppercase(),
        password: "a hash".into(),
        language: None,
        timezone: None,
        terms: None,
        address: None,
        identity: None,
    }
}

/// An address as somebody typed it, with capitals.
pub fn address(address: &str) -> NewAddress {
    NewAddress { lookup: address.into(), display: address.to_uppercase() }
}

pub fn identity(id: &str, provider: &str, subject: &str) -> NewIdentity {
    NewIdentity { id: id.into(), provider: provider.into(), issuer: "issuer".into(), subject: subject.into() }
}

impl Server {
    /// One of Anna's, whose code has the hash "code of <id>", on a server with nine places.
    pub fn invitation(id: &str, handle: Option<&str>) -> NewInvitation {
        NewInvitation {
            id: id.into(),
            code: format!("code of {id}"),
            handle: handle.map(Into::into),
            note: None,
            made_by: Some("1".into()),
            places: Some(9),
            listed: false,
            anew: false,
        }
    }

    pub fn invites(&self, id: &str, handle: Option<&str>) {
        let invitation = Self::invitation(id, handle);
        self.now(move |everyone| joining::invite(everyone, &invitation)).unwrap();
    }

    fn accept(&self, id: &str, person: NewPerson, workspace: Option<NewWorkspace>) -> Outcome<Profile> {
        let code = format!("code of {id}");
        self.now(move |everyone| joining::accept(everyone, &code, &person, workspace.as_ref()))
    }

    fn register(&self, person: NewPerson, accounts: i64, persons: Option<i64>) -> Outcome<Profile> {
        self.now(move |everyone| joining::register(everyone, &person, accounts, persons))
    }

    /// Somebody comes by themselves.
    pub fn joins(&self, id: &str, handle: &str) {
        self.register(person(id, handle), 99, None).unwrap();
    }

    fn opens(&self, now: Time, id: &str) -> bool {
        let code = format!("code of {id}");
        self.at(now, move |everyone| joining::open_invitation(everyone, &code)).is_some()
    }
}

#[test]
fn an_invitation_makes_one_account() {
    let server = Server::with_people();
    server.invites("i", None);
    let invitation = || server.now(joining::invitations).remove(0);
    let made = invitation();
    assert_eq!((&*made.id, made.state, made.made_by.as_deref()), ("i", InvitationState::Open, Some("anna")));
    assert_eq!((made.created_at, made.expires_at), ("2026-12-24T08:00:00.000Z".into(), "2026-12-31T08:00:00.000Z".into()));
    assert_eq!((made.note, made.handle, made.ended_at, made.account), (None, None, None, None));
    assert!(server.opens(NOW, "i"));

    let carla = NewPerson {
        language: Some("de".into()),
        timezone: Some("Europe/Berlin".into()),
        terms: Some("the hash of the terms".into()),
        address: Some(address("carla@example.org")),
        identity: Some(identity("n", "example", "carla")),
        ..person("5", "carla")
    };
    let made = server.accept("i", carla, None).unwrap();
    assert_eq!(made, Profile { id: "5".into(), handle: "carla".into(), name: "CARLA".into(), created_at: NOW.to_string(), kind: Kind::Person, workspace_mode: WorkspaceMode::Hub });
    let chose = server.choices("5").unwrap();
    assert_eq!((chose.language.as_deref(), chose.timezone.as_deref(), chose.terms.unwrap().hash), (Some("de"), Some("Europe/Berlin"), "the hash of the terms".into()));
    assert!(chose.has_password && chose.builder);
    let address = server.now(|everyone| everyone.address("5")).unwrap();
    assert_eq!((address.lookup, address.display), ("carla@example.org".into(), "CARLA@EXAMPLE.ORG".into()));
    assert_eq!(server.now(|everyone| ways_in::find_identity(everyone, "issuer", "carla")).unwrap().user_id, "5");

    let used = invitation();
    assert_eq!((used.state, used.account), (InvitationState::Used, Some(Named { handle: "carla".into(), name: "CARLA".into() })));
    assert_eq!(server.accept("i", person("6", "dora"), None), Err(Refusal::InvalidInvite));
}

#[test]
fn nothing_is_left_of_an_account_that_is_refused() {
    let server = Server::with_people();
    server.invites("i", None);
    server.invites("j", Some("carla"));
    let emma = NewPerson { address: Some(address("emma@example.org")), identity: Some(identity("n", "example", "emma")), ..person("5", "emma") };
    server.register(emma, 99, None).unwrap();
    server.delete("2", "marked");
    server.does("DELETE FROM users WHERE id = ?", &["2"]);
    for (invitation, who, why) in [
        ("none", person("6", "dora"), Refusal::InvalidInvite),
        ("j", person("6", "dora"), Refusal::HandleMismatch),
        ("i", person("6", "carla"), Refusal::Taken),
        ("i", person("6", "anna"), Refusal::Taken),
        ("i", person("6", "admin"), Refusal::Reserved),
        ("i", person("6", "Dora"), Refusal::Invalid),
        // Somebody else has the id, or had it and is not deleted to the end.
        ("i", person("1", "dora"), Refusal::IdTaken),
        ("i", person("2", "dora"), Refusal::IdTaken),
        ("i", NewPerson { address: Some(address("emma@example.org")), ..person("6", "dora") }, Refusal::AddressTaken),
        ("i", NewPerson { identity: Some(identity("m", "example", "emma")), ..person("6", "dora") }, Refusal::IdentityTaken),
    ] {
        let of = format!("{invitation} {who:?}");
        assert_eq!(server.accept(invitation, who, None), Err(why), "{of}");
    }
    assert_eq!(server.state("6"), State::Unknown);
    // The invitations can still be used.
    server.accept("j", person("6", "carla"), None).unwrap();
    server.accept("i", person("7", "dora"), None).unwrap();
}

#[test]
fn an_invitation_holds_a_place_and_its_workspace_uses_it() {
    let server = Server::with_people();
    let places = || server.now(|everyone| everyone.places(2));
    let invite = |id: &str| {
        let invitation = NewInvitation { note: Some("a note".into()), made_by: None, places: Some(2), ..Server::invitation(id, None) };
        server.now(move |everyone| joining::invite(everyone, &invitation)).map(|made| (made.note, made.made_by))
    };
    assert_eq!((invite("i"), invite("j")), (Ok((Some("a note".into()), None)), Ok((Some("a note".into()), None))));
    assert_eq!((places(), invite("k")), (Places { total: 2, used: 0, held: 2, left: 0 }, Err(Refusal::NoPlacesLeft)));

    let workspace = |places, job: Option<&str>| Some(NewWorkspace { places: Some(places), onboarding: true, job: job.map(Into::into) });
    assert_eq!(server.accept("i", person("5", "carla"), workspace(2, Some("a job"))).unwrap().workspace_mode, WorkspaceMode::Provisioned);
    assert_eq!(places(), Places { total: 2, used: 1, held: 1, left: 0 });
    let job = "SELECT id || ' ' || handle || ' ' || type || ' ' || state FROM workspace_jobs";
    assert_eq!((server.finds::<String>(job), server.finds::<String>("SELECT user_id FROM onboarding")), ("a job carla create queued".into(), "5".into()));

    // The server got smaller meanwhile. A board on the hub needs no place.
    assert_eq!(server.accept("j", person("6", "dora"), workspace(1, None)), Err(Refusal::NoPlacesLeft));
    assert_eq!(server.accept("j", person("6", "dora"), None).unwrap().workspace_mode, WorkspaceMode::Hub);
    assert_eq!(places(), Places { total: 2, used: 1, held: 0, left: 1 });
}

#[test]
fn an_invitation_ends_after_a_week_or_when_it_is_withdrawn() {
    use InvitationState::{Expired, Open, Withdrawn};
    let server = Server::with_people();
    server.invites("i", None);
    server.invites("j", None);
    let withdraw = |id: &'static str| server.at(later(HOUR), move |everyone| joining::withdraw(everyone, id)).map(|withdrawn| withdrawn.state);
    assert_eq!((withdraw("j"), withdraw("j"), withdraw("k")), (Ok(Withdrawn), Err(Refusal::Ended), Err(Refusal::NotFound)));
    let end = later(7 * DAY);
    assert_eq!((server.opens(later(HOUR), "j"), server.opens(Time(end.0 - 1), "i"), server.opens(end, "i")), (false, true, false));

    let ran_out = |now, since| server.at(now, move |everyone| joining::any_ran_out(everyone, since));
    assert_eq!((ran_out(Time(end.0 - 1), NOW), ran_out(end, NOW), ran_out(later(8 * DAY), end)), (false, true, false));

    let states = |now| -> Vec<(String, InvitationState)> {
        let all = server.at(now, joining::invitations);
        all.into_iter().map(|invitation| (invitation.id, invitation.state)).collect()
    };
    assert_eq!(states(later(HOUR)), [("i".into(), Open), ("j".into(), Withdrawn)]);
    assert_eq!(states(end), [("i".into(), Expired), ("j".into(), Withdrawn)]);
    // What ended is kept for 90 days.
    assert_eq!(states(later(90 * DAY + HOUR)), [("i".into(), Expired)]);
    assert_eq!(states(Time(end.0 + 90 * DAY)), []);
}

#[test]
fn a_server_takes_so_many_accounts_and_so_many_persons() {
    let server = Server::with_people();
    let register = |id, handle, accounts, persons| server.register(person(id, handle), accounts, persons).err();
    assert_eq!(register("5", "carla", 3, None), Some(Refusal::AccountsFull));
    assert_eq!(register("5", "carla", 9, Some(2)), Some(Refusal::AccountsFull));
    assert_eq!(register("5", "anna", 9, None), Some(Refusal::Taken));
    assert_eq!(register("5", "carla", 4, Some(3)), None);
    // Whoever is being deleted has left.
    assert_eq!(register("6", "dora", 4, Some(3)), Some(Refusal::AccountsFull));
    server.delete("2", "marked");
    assert_eq!(register("6", "dora", 4, Some(3)), None);
}

#[test]
fn sign_ups_without_an_invitation_wait_for_each_other() {
    let server = Server::with_people();
    let sign_up = |ms, client: &'static str, address: &'static str| server.at(later(ms), move |everyone| joining::sign_up(everyone, client, address));
    let held_back = |ms, client: &'static str, address: &'static str| {
        let limits = Limits { per_day: 4, per_client: 2, again_after_ms: 10 * HOUR };
        let held = server.at(later(ms), move |everyone| joining::held_back(everyone, client, address, limits));
        held.map(|HeldBack { limit, retry_after_ms }| (limit, retry_after_ms))
    };
    assert_eq!(held_back(0, "a", "x"), None);
    sign_up(0, "a", "x");
    assert_eq!(held_back(HOUR, "b", "x"), Some((Limit::Address, 9 * HOUR)));
    assert_eq!((held_back(HOUR, "a", "y"), held_back(10 * HOUR, "a", "x")), (None, None));
    sign_up(HOUR, "a", "y");
    assert_eq!(held_back(2 * HOUR, "a", "z"), Some((Limit::Client, 22 * HOUR)));
    sign_up(2 * HOUR, "b", "z");
    sign_up(3 * HOUR, "c", "u");
    assert_eq!(held_back(4 * HOUR, "d", "v"), Some((Limit::Day, 20 * HOUR)));
    assert_eq!((held_back(DAY, "d", "v"), held_back(DAY, "a", "z")), (None, None));
    // Nobody can say from the file who signed up more than a day ago.
    assert_eq!(server.finds::<i64>("SELECT COUNT(*) FROM open_signups"), 3);
}

#[test]
fn whether_a_new_person_may_use_the_builder_is_set_for_the_server() {
    let server = Server::with_people();
    let for_new = || server.now(joining::builder_for_new);
    assert!(for_new());
    server.now(|everyone| joining::set_builder_for_new(everyone, false));
    assert!(!for_new());
    server.joins("5", "carla");
    let builds = |person: &'static str| server.choices(person).unwrap().builder;
    assert_eq!((builds("5"), builds("1")), (false, true));
}
