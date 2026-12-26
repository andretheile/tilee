//! The mails that the hub writes. Whoever has something to say hands it to the [`Post`] in the very step that it tells
//! of, and so it goes out exactly when that is kept. When it is tried again, how many may go in an hour and what to do
//! while the relay is away is nobody else's to know.
//!
//! - An address is in no line of the log: there it has a reference, which only this server can make.
//! - Whoever asks for a code learns nothing about the address, neither from the answer nor from how long the mails of
//!   others take: a code that goes to nobody counts, waits and takes its place at the relay like any other.
//! - The relay is given a mail once. When the hub ends while the relay may have one, that is given up.

mod commands;
mod hour;
mod sending;
mod settings;
mod status;

use std::sync::{Arc, Mutex, PoisonError};

use tilee_kit::limits::Wait;
use tilee_kit::secrets::Key;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Everyone, Kit, Round};
use tilee_net::Net;
use tilee_rules::Language;
use tilee_rules::email::EmailAddress;
use tilee_rules::mails::{Letter, Mail, Report};
use tilee_storage::{Result, State};

pub use commands::{commands, tell_now};
use hour::{Hour, Share};
use sending::{Asked, Sending};
use settings::Settings;

/// Who writes the hub's mails. A copy of it is the same one.
#[derive(Clone)]
pub struct Post(Arc<Inner>);

struct Inner {
    kit: Arc<Kit>,
    references: Key,
    /// `None` on a server that sends no mail.
    way: Option<Way>,
}

struct Way {
    sending: Arc<Sending>,
    /// Looks at what waits.
    round: Round,
    hour: Arc<Mutex<Hour>>,
    admin: Option<EmailAddress>,
}

/// What became of a mail.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Posted {
    /// It goes out.
    Yes,
    /// The person has no confirmed address, or their account is suspended.
    NoAddress,
    /// The server sends no mail, or not now: its relay is away.
    NotNow,
    /// As many were asked for within the hour as may be. After this long there is room for one more.
    Full(Wait),
}

/// What somebody wants a code for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CodeFor {
    NewPassword,
    /// An account, without an invitation.
    OpenSignUp,
    /// What needs an invitation or an account.
    Known,
}

impl Post {
    /// As the operator set it up. A server without mail has a post too, whose log says what it would have sent.
    pub fn open(kit: &Arc<Kit>, env: &Env, net: &Net) -> std::result::Result<Self, Wrong> {
        let way = Settings::read(kit, env, net)?.map(|Settings { relay, at, per_hour, admin }| {
            let (sending, round) = Sending::begin(kit, relay, at);
            Way { sending, round, hour: Arc::new(Mutex::new(Hour::new(per_hour))), admin }
        });
        Ok(Self(Arc::new(Inner { references: kit.secret.key("mail address references v1"), kit: Arc::clone(kit), way })))
    }

    /// Whether the server sends mail at all.
    #[must_use]
    pub fn is_set_up(&self) -> bool {
        self.0.way.is_some()
    }

    /// Writes to a person, in their language. A suspended account is told only what concerns the ways into it. What an
    /// assistant says goes out only when there is room for it.
    pub fn tell(&self, everyone: &Everyone<'_>, person: &str, mail: &Mail<'_>) -> Result<Posted> {
        let is_told = matches!(mail, Mail::Told { .. });
        if (is_told || matches!(mail, Mail::WorkspaceReady { .. })) && everyone.state(person)? != State::Served {
            return Ok(Posted::NoAddress);
        }
        let Some(address) = everyone.address(person)?.and_then(|address| EmailAddress::read(&address.display)) else {
            self.log("mail.no-address", mail.kind());
            return Ok(Posted::NoAddress);
        };
        if let Some(not) = is_told.then(|| self.has_no_room(everyone, Share::Told)).flatten() {
            return Ok(not);
        }
        let language = everyone.language(person)?;
        self.write(everyone, if is_told { Share::Told } else { Share::Rest }, &address, mail.kind(), Some(mail.letter(self.app(), language)))
    }

    /// Writes to an address that is not the account's, or no longer.
    pub fn send(&self, everyone: &Everyone<'_>, to: &EmailAddress, language: Language, mail: &Mail<'_>) -> Result<Posted> {
        self.write(everyone, Share::Rest, to, mail.kind(), Some(mail.letter(self.app(), language)))
    }

    /// Answers somebody who wants a code sent to an address: with the code, with a mail that says why there is none, or
    /// with nothing, which nobody can tell from the other two. [`Posted::NotNow`] and [`Posted::Full`] have nothing to do
    /// with the address.
    pub fn answer(&self, everyone: &Everyone<'_>, to: &EmailAddress, language: Language, what: CodeFor, mail: Option<&Mail<'_>>) -> Result<Posted> {
        let share = match what {
            CodeFor::NewPassword => Share::NewPassword,
            CodeFor::OpenSignUp => Share::OpenSignUp,
            CodeFor::Known => Share::Rest,
        };
        if let Some(not) = self.has_no_room(everyone, share) {
            return Ok(not);
        }
        self.write(everyone, share, to, CODE, mail.map(|mail| mail.letter(self.app(), language)))
    }

    /// Writes to whoever runs the server.
    pub fn report(&self, everyone: &Everyone<'_>, report: &Report<'_>) -> Result<Posted> {
        let (event, posted) = match self.0.way.as_ref().map(|way| &way.admin) {
            Some(Some(admin)) => return self.write(everyone, Share::Rest, admin, report.kind(), Some(report.letter(self.app()))),
            Some(None) => ("mail.no-admin-mail", Posted::NoAddress),
            None => (NOT_SET_UP, Posted::NotNow),
        };
        // The log is all that whoever runs the server has of it.
        match report.about() {
            Some(handle) => self.0.kit.log.info(event, &[("kind", &report.kind()), ("account", &format_args!("@{handle}"))]),
            None => self.log(event, report.kind()),
        }
        Ok(posted)
    }

    /// Deletes what waits for the address of an account that goes, but not what is for whoever runs the server, who may
    /// have the same one.
    pub fn forget(&self, everyone: &Everyone<'_>, address: &EmailAddress) -> Result<()> {
        sending::forget(everyone, &address.to_string(), &Report::KINDS)
    }

    /// Whether a mail for this address waits, of whatever kind.
    pub fn has_for(&self, everyone: &Everyone<'_>, address: &EmailAddress) -> Result<bool> {
        sending::has_for(everyone, &address.to_string())
    }

    /// What the log calls an address.
    #[must_use]
    pub fn reference(&self, address: &EmailAddress) -> String {
        let mut reference = self.0.references.sign_hex(&address.lookup());
        reference.truncate(8);
        reference
    }

    fn app(&self) -> &str {
        &self.0.kit.settings.name
    }

    fn log(&self, event: &str, kind: &str) {
        self.0.kit.log.info(event, &[("kind", &kind)]);
    }

    /// Why nothing more goes out now. That the hour is full is said in the log, as nobody but whoever runs the server can do
    /// something about it.
    fn has_no_room(&self, everyone: &Everyone<'_>, share: Share) -> Option<Posted> {
        let Some(way) = self.0.way.as_ref().filter(|way| !way.sending.is_down()) else { return Some(Posted::NotNow) };
        let mut hour = way.hour.lock().unwrap_or_else(PoisonError::into_inner);
        let wait = hour.check(everyone.now(), share).err()?;
        self.0.kit.log.seldom("mail.hour-full", &[("for", &share.word()), ("MAIL_PER_HOUR", &hour.most()), ("minutes", &wait.minutes())]);
        Some(Posted::Full(wait))
    }

    /// `letter` is what stands in it, or `None` when it goes to nobody.
    fn write(&self, everyone: &Everyone<'_>, share: Share, to: &EmailAddress, kind: &str, letter: Option<Letter>) -> Result<Posted> {
        let Some(way) = &self.0.way else {
            self.log(NOT_SET_UP, kind);
            return Ok(Posted::NotNow);
        };
        let (reference, to) = (self.reference(to), to.to_string());
        let (to, Letter { subject, text }) = match letter {
            Some(letter) => (Some(&*to), letter),
            None => (None, Letter { subject: String::new(), text: String::new() }),
        };
        Asked { kind, is_code: kind == CODE, to, reference: &reference, subject: &subject, text: &text }.wait(everyone)?;
        let (round, hour, now) = (way.round.clone(), Arc::clone(&way.hour), everyone.now());
        everyone.after(move || {
            hour.lock().unwrap_or_else(PoisonError::into_inner).count(now, share);
            round.soon();
        });
        Ok(Posted::Yes)
    }
}

const NOT_SET_UP: &str = "mail.not-set-up";
/// What the table and the log call every answer to somebody who wants a code.
const CODE: &str = "code";
