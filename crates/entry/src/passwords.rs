//! Passwords: signing in with one, and asking a person who is signed in for theirs again. Both count together, so that
//! neither way gives more tries than there are. Whoever has none confirms in another way ([`Confirmations`]).
//!
//! Whoever fails learns nothing of why. A login that nobody has, an account that is being deleted and one without a
//! password cost the same time as a wrong password and get the same answer.

use std::ops::RangeInclusive;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use aws_lc_rs::constant_time::verify_slices_are_equal;
use aws_lc_rs::rand;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::http::header::SET_COOKIE;
use axum::response::{AppendHeaders, Json};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use schemars::JsonSchema;
use scrypt::{Params, scrypt};
use serde::Deserialize;
use tilee_kit::clients::Client;
use tilee_kit::limits::{Failures, Rate};
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::typed::{Body, Done, post};
use tilee_kit::{Answer, Asks, By, Confirmed, Everyone, Password, Place, Refusal, Routes, Who};
use tilee_rules::addresses::{Handle, Person as Named, Server};
use tilee_rules::email::EmailAddress;
use tilee_rules::text;
use tilee_storage::State as Standing;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::task::spawn_blocking;

use crate::confirmations::Confirmations;
use crate::entry::{Entry, SignedIn, Way, WithCookies, busy, not_signed_in, suspended, too_many};
use crate::store::ways_in;

/// How long a new password is, as JavaScript counts it.
const LENGTHS: RangeInclusive<usize> = 10..=LONGEST;
/// No password is longer.
const LONGEST: usize = 1024;
const LONGEST_LOGIN: usize = 300;
const BODY: usize = 16 * 1024;

const WINDOW: Duration = Duration::from_secs(15 * 60);
/// What a client may try within the window, and how often it may fail with one login.
const TRIES: usize = 30;
const FAILURES: usize = 5;
/// How many are hashed at once, each of which takes 32 MB and a processor for a while.
const AT_ONCE: usize = 2;

pub(crate) struct Passwords {
    entry: Arc<Entry>,
    confirmations: Arc<Confirmations>,
    tries: Rate<Client>,
    /// By login, as [`Login::counted`] has it.
    failures: Failures<(String, Client)>,
    hashing: Arc<Semaphore>,
}

#[derive(Deserialize, JsonSchema)]
struct Credentials {
    /// A handle, a person's address on this server or, with an `@`, an e-mail address.
    login: String,
    password: String,
}

/// A new password, which somebody may have for theirs.
pub(crate) struct Chosen(String);

impl Chosen {
    pub fn read(typed: &Password) -> Answer<Self> {
        let long_enough = typed.as_str().filter(|password| LENGTHS.contains(&text::units(password)));
        long_enough.map(|password| Self(password.to_owned())).ok_or_else(|| Refusal::invalid("invalid_password", "the password must have 10 to 1024 characters"))
    }
}

/// One of the few that may hash a password now.
struct Turn {
    _place: OwnedSemaphorePermit,
}

impl Turn {
    /// `work` goes on when nobody waits for it any more, and the turn lasts until it is done.
    async fn used_to<T: Send + 'static>(self, work: impl FnOnce() -> T + Send + 'static) -> Answer<T> {
        let done = spawn_blocking(move || {
            let _turn = self;
            work()
        });
        done.await.map_err(|_| Refusal::impossible("hashing a password panicked"))
    }
}

/// Whose password it could be, and what is kept of it.
struct Kept {
    person: String,
    hash: String,
}

/// What somebody typed for who they are.
struct Login {
    email: Option<String>,
    handle: Option<Handle>,
    /// The form in which its failures are counted: every spelling of an e-mail address is one, and so is every one of a
    /// handle. It is never the account, so that no count shows whether an address and a handle belong together.
    counted: String,
}

impl Login {
    fn read(typed: &str, here: &Server) -> Self {
        let typed = text::trim(typed);
        let handle = Named::read(typed, here).filter(|person| person.server.is_none()).map(|person| person.handle);
        // `anna@tilee.example` names a person of this server, and looks like an e-mail address and may be one.
        let full = handle.as_ref().filter(|_| typed.rfind('@').is_some_and(|at| at > 0)).map(|handle| format!("{handle}@{here}"));
        let email = EmailAddress::read(full.as_deref().unwrap_or(typed)).map(|address| address.lookup());
        let counted = email.clone().or(full).or_else(|| handle.clone().map(String::from)).unwrap_or_else(|| typed.to_lowercase());
        Self { email, handle, counted }
    }

    /// The account whose confirmed e-mail address it is comes before the one whose address on this server it is.
    fn find(&self, everyone: &Everyone<'_>) -> Answer<Option<Kept>> {
        let by_email = self.email.as_ref().map(|email| ways_in::person_at(everyone, email)).transpose()?.flatten();
        let person = match (by_email, &self.handle) {
            (Some(person), _) => person,
            (None, Some(handle)) => match everyone.called(handle)? {
                Some(account) => account.id,
                None => return Ok(None),
            },
            (None, None) => return Ok(None),
        };
        if matches!(everyone.state(&person)?, Standing::Deleting | Standing::Deleted) {
            return Ok(None);
        }
        Kept::of(everyone, person)
    }
}

impl Kept {
    /// `None` for whoever has no password.
    fn of(everyone: &Everyone<'_>, person: String) -> Answer<Option<Self>> {
        Ok(ways_in::password(everyone, &person)?.filter(|hash| !hash.is_empty()).map(|hash| Self { person, hash }))
    }
}

impl Passwords {
    pub fn new(entry: &Arc<Entry>, confirmations: &Arc<Confirmations>) -> Arc<Self> {
        Arc::new(Self {
            entry: Arc::clone(entry),
            confirmations: Arc::clone(confirmations),
            tries: Rate::new(TRIES, WINDOW),
            failures: Failures::new(FAILURES, WINDOW).room_for(50_000),
            hashing: Arc::new(Semaphore::new(AT_ONCE)),
        })
    }

    /// `/api/session`: signing in, and out.
    pub fn routes(self: &Arc<Self>) -> Routes {
        Routes::new().at("/api/session", Who::ANYBODY, post(Self::sign_in).delete(Self::sign_out).with_state(Arc::clone(self)))
    }

    async fn sign_in(State(this): State<Arc<Self>>, from: Client, sent: Body<Credentials>) -> Answer<SignedIn> {
        let Credentials { login, password } = sent.json(BODY).await?;
        if text::units(&login) > LONGEST_LOGIN || text::units(&password) > LONGEST {
            return Err(Refusal::invalid("invalid_body", "the login or the password is too long"));
        }
        let login = Login::read(&login, &this.entry.here);
        let counted = login.counted.clone();
        let wrong = || Refusal::unknown("bad_credentials", "the login or the password is wrong");
        let kept = this.check(counted, password, from, move |everyone| login.find(everyone)).await?.ok_or_else(wrong)?;
        let entry = Arc::clone(&this.entry);
        let begin = this.entry.kit.change_all(move |everyone| {
            // It may have been replaced while it was checked, to lock out whoever knew it.
            if ways_in::password(everyone, &kept.person)?.is_none_or(|hash| hash != kept.hash) {
                return Err(wrong());
            }
            entry.begin_session(everyone, &kept.person, Way::Password)?.ok_or_else(suspended)
        });
        begin.await
    }

    /// Ends the session that the browser has, if any, and has it forget what it kept for that.
    async fn sign_out(State(this): State<Arc<Self>>, headers: HeaderMap) -> Answer<WithCookies<Json<Done>>> {
        let kit = &this.entry.kit;
        let mut cookies = vec![(SET_COOKIE, kit.session.forget())];
        if let Some(session) = kit.session.of(&headers).map(hash) {
            cookies.extend(this.confirmations.forget(&session, &headers).map(|cookie| (SET_COOKIE, cookie)));
            let end = kit.change_all(move |everyone| {
                let person = everyone.acts(&session)?.map(|acts| acts.person);
                everyone.end_session(&session)?;
                Ok(person)
            });
            if let Some(person) = end.await? {
                kit.end_those_who_may_not(Some(&person)).await;
            }
        }
        Ok((AppendHeaders(cookies), Json(Done::IT_IS)))
    }

    /// Whether somebody who is signed in is the person, whose password it is: what [`tilee_kit::Kit::confirm`] asks.
    pub async fn confirm(self: Arc<Self>, Asks { caller, client, headers }: Asks, password: Password, place: Place) -> Answer<Confirmed> {
        let By::Session { person, session } = caller.by else { return Err(not_signed_in()) };
        let (kit, id) = (&self.entry.kit, person.to_string());
        let find = kit.look_at_all(move |everyone| Ok((everyone.account(&id)?, Kept::of(everyone, id)?)));
        let (Some(account), kept) = find.await? else { return Err(not_signed_in()) };
        let Some(kept) = kept else {
            let message = "this account has no password: confirm that it is you by signing in with the service you use for it, then try again";
            let confirmed = self.confirmations.take(&session, place, &headers, kit.clock.now());
            return confirmed.ok_or_else(|| Refusal::unknown("confirmation_required", message));
        };
        let given = password.as_str().filter(|password| text::units(password) <= LONGEST);
        let password = given.ok_or_else(|| Refusal::invalid("password_required", "enter your current password to continue"))?;
        // Counted with those who sign in with this handle.
        let right = self.check(account.handle, password.to_owned(), client, |_| Ok(Some(kept))).await?;
        right.map(|_| Confirmed::default()).ok_or_else(|| Refusal::unknown("bad_credentials", "the password is wrong"))
    }

    /// What is kept of a new password.
    pub async fn hash(&self, Chosen(password): Chosen) -> Answer<String> {
        self.turn()?.used_to(move || hash_of(&password)).await
    }

    fn turn(&self) -> Answer<Turn> {
        let place = Arc::clone(&self.hashing).try_acquire_owned();
        place.map(|place| Turn { _place: place }).map_err(|_| busy("other passwords are being checked right now; try again in a moment"))
    }

    /// Whose password it is, if it is the one of whom `find` finds. The limits come before anybody is looked up.
    async fn check(&self, login: String, password: String, from: Client, find: impl FnOnce(&Everyone<'_>) -> Answer<Option<Kept>> + Send + 'static) -> Answer<Option<Kept>> {
        let kit = &self.entry.kit;
        let now = kit.clock.now();
        // Whoever comes when there is no room has not tried, and tries again in a moment.
        let turn = self.turn()?;
        self.tries.take(from, now).map_err(|wait| too_many(wait, "too many sign-in attempts from your address; try again in 15 minutes"))?;
        let tried = (login, from);
        self.failures.check(&tried, Some(from), now).map_err(|wait| too_many(wait, "too many failed sign-ins; try again in 15 minutes"))?;

        let kept = kit.look_at_all(find).await?;
        let against = kept.as_ref().map(|kept| kept.hash.clone());
        let is_right = turn.used_to(move || is_of(&password, against.as_deref().unwrap_or(&NOBODYS))).await?;
        if is_right {
            self.failures.clear(&tried);
        } else {
            self.failures.fail(tried, Some(from), now);
            self.entry.refused(kept.as_ref().map(|kept| kept.person.as_str()), Way::Password);
        }
        Ok(kept.filter(|_| is_right))
    }
}

/// For a login that nobody has, so that it takes as long to be refused.
static NOBODYS: LazyLock<String> = LazyLock::new(|| hash_of(&random_secret()));

/// The binary logarithm of scrypt's N; its r and p; and how many bytes the salt and the key have.
const COST: (u8, u32, u32) = (15, 8, 1);
const SALT: usize = 16;
const KEY: usize = 64;

/// `scrypt$32768$8$1$<salt>$<key>`, each with a salt of its own.
fn hash_of(password: &str) -> String {
    let mut salt = [0; SALT];
    // The system's own source, whose failure leaves nothing that could be done safely.
    rand::fill(&mut salt).expect("the system gives random bytes");
    let (log_n, r, p) = COST;
    let params = Params::new(log_n, r, p).expect("these are in scrypt's bounds");
    let key = derive(password, &salt, &params, KEY).expect("the key has a length that scrypt gives");
    format!("scrypt${}${r}${p}${}${}", 1_u32 << log_n, URL_SAFE_NO_PAD.encode(salt), URL_SAFE_NO_PAD.encode(key))
}

/// Whether what is kept of a password was made from this one, with whatever cost.
fn is_of(password: &str, kept: &str) -> bool {
    let read = || {
        let [n, r, p, salt, key] = kept.strip_prefix("scrypt$")?.split('$').collect::<Vec<_>>().try_into().ok()?;
        let n: u32 = n.parse().ok()?;
        let params = Params::new(u8::try_from(n.is_power_of_two().then(|| n.ilog2())?).ok()?, r.parse().ok()?, p.parse().ok()?).ok()?;
        let [salt, key] = [salt, key].map(|part| URL_SAFE_NO_PAD.decode(part));
        Some((params, salt.ok()?, key.ok()?))
    };
    let Some((params, salt, key)) = read() else { return false };
    derive(password, &salt, &params, key.len()).is_some_and(|derived| verify_slices_are_equal(&derived, &key).is_ok())
}

/// A password is the same on every keyboard, however it makes its accents.
fn derive(password: &str, salt: &[u8], params: &Params, length: usize) -> Option<Vec<u8>> {
    let mut key = vec![0; length];
    scrypt(text::composed(password).as_bytes(), salt, params, &mut key).ok()?;
    Some(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_passwords_that_are_kept() {
        let plain = "scrypt$32768$8$1$JFzbwTBpr4VEi3K5q7wtEQ$6-OwvFC6Ni4W5WPiPnd50d6Ih-k14P8vYVrSgeExuZW68N04jwN4sODGYaGrcEK2meDPgS0yEDRue3p3fOJJ6g";
        let accents = "scrypt$32768$8$1$QoB-H98EzlfQf5M4IoaaOw$ZehxwaHKsxFZATnVseezlrAEpATs2Ia4DDz6svse59PVspSVSWExsODcP1mxhDrmZu8y5gna6jAP50A5ZFWq8g";
        assert!(is_of("correct horse battery", plain) && !is_of("correct horse batterz", plain));
        assert!(is_of("Bu\u{308}cherwurm 1984", accents) && is_of("B\u{fc}cherwurm 1984", accents));
    }

    #[test]
    fn keeps_one_with_a_salt_of_its_own() {
        let [one, other] = [hash_of("correct horse battery"), hash_of("correct horse battery")];
        assert!(one != other && is_of("correct horse battery", &one) && !is_of("Correct horse battery", &one));
        assert_eq!(one.len(), "scrypt$32768$8$1$".len() + 22 + 1 + 86);
    }

    #[test]
    fn nothing_is_the_password_of_what_is_no_hash() {
        for kept in [
            "",
            "scrypt",
            "scrypt$32768$8$1$AAAA$",
            "scrypt$1000$8$1$AAAA$AAAA",
            "scrypt$0$8$1$AAAA$AAAA",
            "scrypt$2$0$1$AAAA$AAAA",
            "bcrypt$2$1$1$AAAA$AAAA",
            "scrypt$2$1$1$AAAA$AAAA$",
        ] {
            assert!(!is_of("", kept), "{kept}");
        }
    }

    #[test]
    fn a_login_is_counted_the_same_however_it_is_typed() {
        let here = Server::try_from("tilee.example").unwrap();
        for (typed, email, handle, counted) in [
            ("anna", None, Some("anna"), "anna"),
            (" @Anna ", None, Some("anna"), "anna"),
            ("Anna@Tilee.example", Some("anna@tilee.example"), Some("anna"), "anna@tilee.example"),
            ("@anna@tilee.example:443", Some("anna@tilee.example"), Some("anna"), "anna@tilee.example"),
            ("Anna@Example.org", Some("anna@example.org"), None, "anna@example.org"),
            ("anna@example.org:25", None, None, "anna@example.org:25"),
            ("No such Thing", None, None, "no such thing"),
        ] {
            let login = Login::read(typed, &here);
            assert_eq!((login.email.as_deref(), login.handle.as_deref(), login.counted.as_str()), (email, handle, counted), "{typed}");
        }
        // A server without a host's name in its address has no e-mail addresses.
        let login = Login::read("ANNA@localhost:4400", &Server::try_from("localhost:4400").unwrap());
        assert_eq!((login.email, login.handle.as_deref(), login.counted.as_str()), (None, Some("anna"), "anna@localhost:4400"));
    }
}
