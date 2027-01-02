//! How a person comes to have an account: with an administrator's invitation, or by themselves on a server that is open to
//! anybody.
//!
//! Every way ends in [`Joining::join`], which makes the account and signs its person in. An invitation makes one with a
//! workspace that the server runs, for which it held a place; the board of anybody else is on the hub. While the server is
//! the plain chat alone nobody has a board, and whoever is invited gets their workspace once there are boards and they open
//! theirs (first_visit.rs).

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::clients::{Client, Network};
use tilee_kit::limits::{Failures, Wait};
use tilee_kit::secrets::{Key, hash, random_secret};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Everyone, Kit, Refusal, moment};
use tilee_rules::addresses::Handle;
use tilee_rules::email::EmailAddress;
use tilee_storage::Profile;
use tilee_workspaces::{Making, Mode, Workspaces};

use crate::entry::{Entry, SignedIn, Way, too_many, too_many_codes};
use crate::first_visit;
use crate::invitations::tell_operators;
use crate::store::joining::{self, HeldBack, Limit, Limits, NewAddress, NewInvitation, NewPerson, NewWorkspace};
use crate::store::{self, Outcome, Refusal as Refused};

/// How many a client may ask for in a day without an invitation: one of so many of the day's, and these in any case. Behind
/// one client there may be a whole office, or many customers of a mobile network, and a day for many brings many of them.
const CLIENT_SHARE: i64 = 25;
const PER_CLIENT: i64 = 5;
/// How long after one for the same address.
const AGAIN_AFTER: Duration = Duration::from_secs(10 * 60);
/// One of so many of a day's sign-ups may come from one IPv6 network. A client is a /64, and an ordinary line at home has
/// hundreds of them: whoever has one could otherwise use up the day for everybody.
const NETWORK_SHARE: i64 = 5;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// Who may have an account: `REGISTRATION`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Registration {
    /// Whoever has an invitation.
    Invite,
    /// Anybody.
    Open,
    /// Nobody more.
    Closed,
}

impl Registration {
    pub fn read(env: &Env) -> Result<Self, Wrong> {
        env.one_of("REGISTRATION", &[("invite", Self::Invite), ("open", Self::Open), ("closed", Self::Closed)])
    }
}

/// An invitation that somebody came with.
#[derive(Clone, Debug)]
pub(crate) struct Invite {
    pub id: Arc<str>,
    /// The hash of its code.
    pub code: String,
    /// The only handle that it is for.
    pub handle: Option<String>,
}

pub(crate) struct Joining {
    entry: Arc<Entry>,
    workspaces: Workspaces,
    pub registration: Registration,
    /// How many accounts the server takes, persons and page accounts.
    pub accounts: i64,
    persons: Option<i64>,
    /// Everybody may know how many more people it takes.
    says_what_is_left: bool,
    a_day: i64,
    /// The sign-ups of each IPv6 network.
    of_network: Failures<Network>,
    /// Whoever asks for an account without an invitation is counted by an HMAC of who they are.
    counted: Key,
}

impl Joining {
    pub fn new(entry: &Arc<Entry>, workspaces: &Workspaces, env: &Env) -> Result<Arc<Self>, Wrong> {
        let registration = Registration::read(env)?;
        if registration == Registration::Open {
            check_open(env, entry.post.is_set_up(), workspaces.making())?;
        }
        let accounts = env.count("MAX_ACCOUNTS", 1, 100_000, 1000)?;
        let persons = env.get("MAX_PEOPLE").map(|_| env.count("MAX_PEOPLE", 1, 100_000, accounts)).transpose()?;
        if let Some(persons) = persons.filter(|persons| *persons > accounts) {
            return Err(Wrong(format!(
                "MAX_PEOPLE ({persons}) must not be larger than MAX_ACCOUNTS ({accounts}), which counts every account, persons and page accounts: set MAX_ACCOUNTS to \
                 at least {persons}, or MAX_PEOPLE to at most {accounts}"
            )));
        }
        let a_day = env.count("MAX_SIGNUPS_PER_DAY", 0, 1000, 100)?.cast_signed();
        let counted = entry.kit.secret.key("mail address references v1");
        let (accounts, persons) = (accounts.cast_signed(), persons.map(u64::cast_signed));
        let says_what_is_left = env.switch("ACCOUNTS_LEFT_SHOWN", true)? && registration == Registration::Open;
        let of_network = Failures::new(usize::try_from((a_day / NETWORK_SHARE).max(PER_CLIENT)).unwrap_or(usize::MAX), DAY);
        Ok(Arc::new(Self { entry: Arc::clone(entry), workspaces: workspaces.clone(), registration, accounts, persons, says_what_is_left, a_day, of_network, counted }))
    }

    /// How many more people can have an account, where anybody can and the server says so.
    pub fn left(&self, everyone: &Everyone<'_>) -> Answer<Option<i64>> {
        if !self.says_what_is_left {
            return Ok(None);
        }
        let has = everyone.count()?;
        let persons = self.persons.map_or(i64::MAX, |persons| persons - has.persons);
        Ok(Some(persons.min(self.accounts - has.accounts).max(0)))
    }

    /// Refuses somebody who cannot have an account now, whatever they say of themselves. `code` is the hash of the
    /// invitation's code that they came with, if they came with one.
    pub fn admits(&self, everyone: &Everyone<'_>, code: Option<&str>) -> Answer<Option<Invite>> {
        let closed = |what: &str| Refusal::conflict("registration_closed", format!("{what} switched off on this server: no new account can be made now"));
        match (code, self.registration) {
            (Some(code), registration) => {
                let invitation = joining::open_invitation(everyone, code)?.ok_or_else(invalid_invite)?;
                if registration == Registration::Closed {
                    return Err(closed("invitations are"));
                }
                Ok(Some(Invite { id: invitation.id.into(), code: code.to_owned(), handle: invitation.handle }))
            }
            (None, Registration::Open) => {
                let has = everyone.count()?;
                if has.accounts >= self.accounts {
                    return Err(full("accounts (MAX_ACCOUNTS)"));
                }
                if self.persons.is_some_and(|persons| has.persons >= persons) {
                    return Err(full("people (MAX_PEOPLE)"));
                }
                Ok(None)
            }
            (None, Registration::Invite) => Err(invalid_invite()),
            (None, Registration::Closed) => Err(closed("registration is")),
        }
    }

    /// Counts somebody who asks for an account without an invitation, and refuses when it is one too many for a while. The
    /// answer is the same for an address that has an account already.
    pub fn count(&self, everyone: &Everyone<'_>, address: &EmailAddress, from: Client) -> Answer<()> {
        let too_many_today = |wait| too_many(wait, "too many sign-ups were asked for from your address today; try again tomorrow");
        // Behind one IPv4 network there may be the customers of a whole provider.
        let network = from.networks().map(|[narrow, _]| narrow).filter(|network| matches!(network, Network::V6(..)));
        let now = self.entry.kit.clock.now();
        let (client, address) = (self.counted.sign_hex(&format!("client\n{from}")), self.counted.sign_hex(&address.mailbox()));
        let again_after_ms = i64::try_from(AGAIN_AFTER.as_millis()).unwrap_or(i64::MAX);
        let limits = Limits { per_day: self.a_day, per_client: (self.a_day / CLIENT_SHARE).max(PER_CLIENT), again_after_ms };
        let Some(HeldBack { limit, retry_after_ms }) = joining::held_back(everyone, &client, &address, limits)? else {
            if let Some(network) = network {
                self.of_network.check(&network, None, now).map_err(too_many_today)?;
                self.of_network.fail(network, None, now);
            }
            return Ok(joining::sign_up(everyone, &client, &address)?);
        };
        let wait = Wait(Duration::from_millis(retry_after_ms.unsigned_abs()));
        Err(match limit {
            Limit::Address => too_many_codes("address").retry_after(wait),
            Limit::Client => too_many_today(wait),
            Limit::Day => {
                self.entry.kit.log.seldom("codes.signups-full", &[("MAX_SIGNUPS_PER_DAY", &self.a_day), ("minutes", &wait.minutes())]);
                let message = "as many people signed up today as this server takes in a day; try again tomorrow";
                Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_signups", message).retry_after(wait)
            }
        })
    }

    /// Refuses somebody who cannot have an account of this handle now. It is asked before their password is hashed, so that
    /// nobody has that done for nothing.
    pub(crate) fn may_join(&self, everyone: &Everyone<'_>, handle: &str, code: Option<&str>) -> Answer<Option<Invite>> {
        let invite = self.admits(everyone, code)?;
        if invite.as_ref().and_then(|invite| invite.handle.as_ref()).is_some_and(|only| only != handle) {
            return Err(Refusal::invalid("handle_mismatch", "this invite is for another handle"));
        }
        if let Some(problem) = Problem::of(everyone, handle, code)? {
            return Err(problem.into());
        }
        if invite.is_some() && self.workspaces.making().for_the_invited() {
            let places = self.workspaces.making().places(everyone)?;
            if places.used >= places.total {
                let message = "this server has no place left for a new workspace (MAX_WORKSPACES); ask the person who sent you the invitation";
                return Err(Refusal::conflict("no_places_left", message));
            }
        }
        Ok(invite)
    }

    /// Makes the account of somebody who showed who they are, uses up their invitation, and signs them in. Whoever calls it
    /// has made sure of the address and the identity of `person`, whose `id` is given here. `provider` is the name of the one
    /// that says who they are.
    pub fn join(&self, everyone: &Everyone<'_>, person: NewPerson, code: Option<&str>, provider: Option<&str>) -> Answer<SignedIn> {
        let invite = self.may_join(everyone, &person.handle, code)?;
        let workspace = (invite.is_some() && self.workspaces.making().for_the_invited()).then_some(NewWorkspace { places: None, onboarding: true, job: None });
        let account = with_a_number(&self.entry.kit, person, provider, |person| match &invite {
            Some(invite) => joining::accept(everyone, &invite.code, person, workspace.as_ref()),
            None => joining::register(everyone, person, self.accounts, self.persons),
        })?;
        if workspace.is_some() {
            self.workspaces.make(everyone, &account)?;
        }
        if invite.is_some() {
            if !self.entry.kit.settings.boards {
                first_visit::put_off(everyone, &account.id)?;
            }
            self.entry.tell_operators(everyone);
        }
        let way = if invite.is_some() { Way::Invitation } else { Way::Open };
        self.entry.begin_session(everyone, &account.id, way)?.ok_or_else(|| Refusal::impossible("a new account cannot be signed in to"))
    }
}

/// Makes a person's account in one step, for a server that a test runs. It is as an invitation makes one, with a workspace
/// that is the server's to run, and as it is long after: past the first visit. `password` is a hash.
pub fn add_person(kit: &Kit, everyone: &Everyone<'_>, handle: &str, name: &str, password: &str, address: Option<&EmailAddress>) -> Answer<Profile> {
    if let Some(problem) = Problem::of(everyone, handle, None)? {
        return Err(problem.into());
    }
    let code = hash(&random_secret());
    let invitation = NewInvitation { id: hash(&code), code, handle: None, note: None, made_by: None, places: None, listed: false, anew: false };
    joining::invite(everyone, &invitation)?.map_err(|_| Refusal::impossible("a server for tests has room for everybody"))?;
    let person = NewPerson {
        id: String::new(),
        handle: handle.to_owned(),
        name: name.to_owned(),
        password: password.to_owned(),
        language: None,
        timezone: None,
        terms: None,
        address: address.map(NewAddress::from),
        identity: None,
    };
    let workspace = NewWorkspace { places: None, onboarding: false, job: None };
    with_a_number(kit, person, None, |person| joining::accept(everyone, &invitation.code, person, Some(&workspace)))
}

/// Makes the account of a person, whose handle is free, with a number that is no other account's. `provider` is the name of
/// the one that says who they are.
fn with_a_number(kit: &Kit, mut person: NewPerson, provider: Option<&str>, make: impl Fn(&NewPerson) -> tilee_storage::Result<Outcome<Profile>>) -> Answer<Profile> {
    let mut drawn = 0;
    loop {
        person.id = kit.tuning.account_number(&person.handle, drawn);
        return Err(match make(&person)? {
            Ok(account) => return Ok(account),
            Err(Refused::IdTaken) => {
                drawn += 1;
                continue;
            }
            Err(Refused::IdentityTaken) => {
                let with = provider.unwrap_or("another service");
                Refusal::conflict("identity_taken", format!("this sign-in with {with} belongs to another account already: sign in with it"))
            }
            Err(Refused::AddressTaken) => {
                let instead = provider.map(|name| format!("to it with its password, and add sign-in with {name} in Settings"));
                let instead = instead.as_deref().unwrap_or("with it instead");
                Refusal::conflict("address_taken", format!("this address belongs to another account already: sign in {instead}"))
            }
            Err(_) => Refusal::impossible("an account that could be made was refused"),
        });
    }
}

/// Why nobody can have a handle, as the page asks it while somebody types one.
#[derive(Debug)]
pub(crate) struct Problem {
    pub what: Unfit,
    pub message: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "HandleProblem")]
pub(crate) enum Unfit {
    /// It has not the form of one.
    Invalid,
    /// No account may have it.
    Reserved,
    Taken,
}

impl Problem {
    /// Why somebody cannot have this handle, with the invitation of this code or without one.
    pub fn of(everyone: &Everyone<'_>, handle: &str, code: Option<&str>) -> Answer<Option<Self>> {
        Ok(store::handle_problem(everyone, handle, code, false)?.map(|refused| Self::new(handle, &refused)))
    }

    /// The same as far as the word itself tells.
    pub(crate) fn in_word(handle: &str) -> Option<Self> {
        match Handle::try_from(handle) {
            Err(_) => Some(Self::new(handle, &Refused::Invalid)),
            Ok(word) => (!word.is_for_accounts()).then(|| Self::new(handle, &Refused::Reserved)),
        }
    }

    /// The same for whoever runs the server, who can do something about a workspace that nothing but a machine's report
    /// names.
    pub(crate) fn for_operator(everyone: &Everyone<'_>, handle: &str, refused: &Refused) -> Answer<Refusal> {
        let is_listed_only = store::handle_problem(everyone, handle, None, true)?.is_none();
        Ok(match everyone.listed_workspace(handle)?.filter(|_| is_listed_only) {
            Some(listed) => Refusal::conflict(
                "handle_taken",
                format!(
                    "the handle \"{handle}\" is taken: the provisioner of the machine \"{machine}\" lists a workspace of that name (its last report {at}). If that \
                     workspace is this person's (the hub's data was restored from a backup older than it), give --take-listed; if the machine is gone for good, forget its \
                     report with forget-inventory {machine}",
                    machine = listed.machine,
                    at = moment(listed.reported_at.as_deref())
                ),
            ),
            None => Self::new(handle, refused).into(),
        })
    }

    pub fn new(handle: &str, refused: &Refused) -> Self {
        let (what, message) = match refused {
            Refused::Invalid => {
                (Unfit::Invalid, format!("\"{handle}\" is not a valid handle: use 1 to 40 lowercase letters, digits, \"_\" and \"-\", starting with a letter or digit"))
            }
            Refused::Reserved => (Unfit::Reserved, format!("\"{handle}\" is reserved")),
            _ => (Unfit::Taken, format!("the handle \"{handle}\" is already taken")),
        };
        Self { what, message }
    }
}

impl From<Problem> for Refusal {
    fn from(Problem { what, message }: Problem) -> Self {
        match what {
            Unfit::Taken => Self::conflict("handle_taken", message),
            Unfit::Invalid => Self::invalid("invalid_handle", message),
            Unfit::Reserved => Self::invalid("reserved_handle", message),
        }
    }
}

impl Entry {
    /// Tells those who run the server that their list of invitations and new accounts is another one now.
    pub(crate) fn tell_operators(&self, everyone: &Everyone<'_>) {
        let live = self.kit.live.clone();
        everyone.after(move || tell_operators(&live));
    }
}

fn invalid_invite() -> Refusal {
    Refusal::missing("invalid_invite", "this invite is not valid: it may have been used, withdrawn or have expired")
}

/// The server has as many accounts as it takes.
pub(crate) fn full(of: &str) -> Refusal {
    Refusal::conflict("accounts_full", format!("this server has reached its maximum number of {of}"))
}

/// What a server that is open to strangers has to have, and that it never gives one of them a container by itself.
fn check_open(env: &Env, has_mail: bool, making: Making) -> Result<(), Wrong> {
    let wrong = |message: &str| Err(Wrong(message.to_owned()));
    if !has_mail {
        return wrong("REGISTRATION=open needs mail: set MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE (compose/mail.yaml), or set REGISTRATION=invite");
    }
    if env.get("PRIVACY_FILE").is_none() {
        return wrong("REGISTRATION=open needs a privacy notice: set PRIVACY_FILE to the file that holds it, or set REGISTRATION=invite");
    }
    if making.mode == Mode::Provisioned {
        // Only a server that makes workspaces can do so for whoever asks later.
        return wrong(if env.get("PROVISIONER_SOCKET").is_some() {
            "REGISTRATION=open never gives a stranger a container by itself: with PROVISIONER_SOCKET set, set WORKSPACE_MODE=hybrid (a new account starts with a board on the \
             hub and may ask for a managed workspace while places are left) or WORKSPACE_MODE=byo"
        } else {
            "REGISTRATION=open never gives a new account a workspace made by the server: set WORKSPACE_MODE=byo or WORKSPACE_MODE=hybrid"
        });
    }
    Ok(())
}
