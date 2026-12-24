//! Who a request acts for.

use std::fmt;
use std::sync::Arc;

use axum::extract::{FromRequestParts, OptionalFromRequestParts};
use axum::http::Method;
use axum::http::request::Parts;
use tilee_rules::run_paths;
use tilee_storage::{Everyone, LOCAL};

use crate::refusal::{Answer, Refusal};

type Holds = Arc<dyn Fn(&Everyone<'_>) -> Answer<bool> + Send + Sync>;

/// Who asks: an account, and what acts for it. A handler that takes a `Caller` is only for those who are signed in;
/// one that takes an `Option<Caller>` is for everybody.
#[derive(Clone)]
pub struct Caller {
    /// The account it acts for: a person's own, or a page account that the person manages.
    pub account: Arc<str>,
    pub by: By,
    holds: Holds,
    runs_server: bool,
}

/// What acts for an account, known from how the request signed in and never from what it says of itself. Secrets are
/// here as they are kept, by their hash.
#[derive(Clone, Debug, PartialEq)]
pub enum By {
    /// Whoever uses a hub without accounts, on their own computer. A person cannot be told from an agent there.
    Local,
    /// A person in a browser. `person` is another account than the caller's while they act for a page account.
    Session { person: Arc<str>, session: Arc<str> },
    /// The account's workspace.
    Workspace { token: Arc<str> },
    /// A run of one of the account's agents, or a check of one.
    Run(Run),
    /// A connector of the account.
    Connector { id: Arc<str>, name: Arc<str>, token: Arc<str> },
    /// An app that the person let in, which may do what `scopes` say.
    App { scopes: Arc<[String]> },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub id: Arc<str>,
    pub kind: RunKind,
}

#[derive(Clone, Debug, PartialEq)]
pub enum RunKind {
    Builder,
    /// The assistant, in a chat with its person.
    Assistant,
    /// The assistant again, for this routine.
    Routine(Arc<str>),
}

impl RunKind {
    /// Whether such a run may use `method` on `path`, which is without its query.
    #[must_use]
    pub fn may(&self, method: &Method, path: &str) -> bool {
        let kind = match self {
            Self::Builder => run_paths::RunKind::Builder,
            Self::Assistant => run_paths::RunKind::Assistant,
            Self::Routine(_) => run_paths::RunKind::Routine,
        };
        run_paths::may(kind, method.as_str(), path)
    }
}

impl Caller {
    /// `holds` says whether what signed it in is still valid.
    pub fn new(account: impl Into<Arc<str>>, by: By, holds: impl Fn(&Everyone<'_>) -> Answer<bool> + Send + Sync + 'static) -> Self {
        Self { account: account.into(), by, holds: Arc::new(holds), runs_server: false }
    }

    /// The one user of a hub without accounts.
    pub(crate) fn local() -> Self {
        Self::new(LOCAL, By::Local, |_| Ok(true))
    }

    /// A person in a browser, who acts for `account`: their own, or one that they manage.
    pub(crate) fn signed_in(account: Arc<str>, person: Arc<str>, session: Arc<str>, runs_server: bool) -> Self {
        let (of, acts_for) = (Arc::clone(&session), Arc::clone(&account));
        let caller = Self::new(account, By::Session { person, session }, move |everyone| Ok(everyone.acts(&of)?.is_some_and(|acts| *acts.account == *acts_for)));
        Self { runs_server, ..caller }
    }

    /// The person who asks in a browser, who is the one a page account's manager is as well.
    #[must_use]
    pub fn person(&self) -> Option<&Arc<str>> {
        match &self.by {
            By::Session { person, .. } => Some(person),
            _ => None,
        }
    }

    /// Whether it is one of the people who run the server, in a browser. They are that also while they act for a page
    /// account, and nothing else that acts for them is.
    #[must_use]
    pub fn runs_server(&self) -> bool {
        self.runs_server
    }

    /// Whether it may still act for the account, asked where something is decided: a body may have taken its time, and
    /// a session, a token or a run may have ended meanwhile.
    pub fn still(&self, everyone: &Everyone<'_>) -> Answer<()> {
        if (self.holds)(everyone)? {
            return Ok(());
        }
        Err(match &self.by {
            By::Local => Refusal::impossible("a hub without accounts refused its one user"),
            By::Session { session, .. } if everyone.acts(session)?.is_some() => Refusal::forbidden("not_acting", "you no longer act for this account; nothing was changed"),
            By::Session { .. } => Refusal::unknown("not_signed_in", "sign in first: the session has ended"),
            By::Workspace { .. } => Refusal::unknown("invalid_token", "the workspace token is not valid (it may have been replaced or revoked)"),
            By::Run(_) => Refusal::unknown("invalid_token", "the run token is not valid: its run has ended"),
            By::Connector { .. } => {
                Refusal::unknown("invalid_token", "the connector token is not valid (it may have been replaced, ended by a new password, or its connector removed)")
            }
            By::App { .. } => Refusal::unknown("invalid_token", "the app's access has ended (the person removed it, or a new password ended it)"),
        })
    }
}

impl fmt::Debug for Caller {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Caller").field("account", &self.account).field("by", &self.by).finish_non_exhaustive()
    }
}

impl<S: Sync> FromRequestParts<S> for Caller {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Answer<Self> {
        parts.extensions.get().cloned().ok_or_else(|| Refusal::unknown("not_signed_in", "sign in first"))
    }
}

impl<S: Sync> OptionalFromRequestParts<S> for Caller {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Answer<Option<Self>> {
        Ok(parts.extensions.get().cloned())
    }
}
