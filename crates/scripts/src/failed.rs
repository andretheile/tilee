//! Why a script could not be had, and when it is asked for again.

use std::time::Duration;

use tilee_net::{Failure, StatusCode};

const MINUTE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// The host has no such file.
    Missing,
    TooLarge,
    /// The host sent it elsewhere, which is not followed.
    Redirect,
    /// The host's address or certificate was not accepted.
    Refused,
    /// The host said another word than that it has none.
    Status,
    /// Nothing came, which may pass.
    Unreachable,
}

impl Reason {
    const ALL: [Self; 6] = [Self::Missing, Self::TooLarge, Self::Redirect, Self::Refused, Self::Status, Self::Unreachable];

    /// The word that is stored for it.
    pub fn name(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::TooLarge => "too_large",
            Self::Redirect => "redirect",
            Self::Refused => "refused",
            Self::Status => "status",
            Self::Unreachable => "unreachable",
        }
    }

    pub fn named(name: &str) -> Self {
        Self::ALL.into_iter().find(|reason| reason.name() == name).unwrap_or(Self::Unreachable)
    }

    /// How long it is left alone. A file that is missing may be a version that a tile named before it was published.
    pub(crate) fn again_after(self) -> Duration {
        match self {
            Self::Unreachable => 15 * MINUTE,
            Self::Missing => 60 * MINUTE,
            Self::TooLarge | Self::Redirect | Self::Refused | Self::Status => 24 * 60 * MINUTE,
        }
    }
}

impl From<&Failure> for Reason {
    fn from(failure: &Failure) -> Self {
        match failure {
            Failure::Status { status, .. } => match *status {
                StatusCode::NOT_FOUND | StatusCode::GONE => Self::Missing,
                status if status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error() => Self::Unreachable,
                _ => Self::Status,
            },
            Failure::TooLarge { .. } => Self::TooLarge,
            Failure::Redirect { .. } => Self::Redirect,
            Failure::NotPublic(_) | Failure::Tls { .. } | Failure::Address { .. } | Failure::Encoded { .. } => Self::Refused,
            Failure::Lookup(_) | Failure::Connect { .. } | Failure::BrokeOff(_) | Failure::NotHttp(_) | Failure::Timeout { .. } => Self::Unreachable,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_may_pass_is_tried_again_soon_and_what_will_not_the_next_day() {
        let status = |code| Failure::Status { host: "cdn.jsdelivr.net".into(), status: StatusCode::from_u16(code).unwrap() };
        let tls = Failure::Tls { host: "cdn.jsdelivr.net".into(), why: "CERT_HAS_EXPIRED" };
        for (failure, reason, minutes) in [
            (status(404), Reason::Missing, 60),
            (status(410), Reason::Missing, 60),
            (status(429), Reason::Unreachable, 15),
            (status(503), Reason::Unreachable, 15),
            (status(403), Reason::Status, 24 * 60),
            (Failure::Lookup("cdn.jsdelivr.net".into()), Reason::Unreachable, 15),
            (tls, Reason::Refused, 24 * 60),
        ] {
            assert_eq!((Reason::from(&failure), reason.again_after()), (reason, minutes * MINUTE), "{failure}");
        }
        assert!(Reason::ALL.into_iter().all(|reason| Reason::named(reason.name()) == reason));
    }
}
