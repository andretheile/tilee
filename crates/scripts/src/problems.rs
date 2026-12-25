//! What a board's pages are missing of their scripts, in sentences for its owner.

use tilee_document::CodeHost;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::say;

use crate::address::Fault;
use crate::bounds::{Bound, Bounds};
use crate::failed::Reason;
use crate::fetched::PARTS_MOST;

/// Something that a tile's page has to do without.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub tile: TileName,
    /// It does not pass by itself: the page has to change, or an administrator took the script down.
    pub is_error: bool,
    pub said: Sentence,
}

/// What is missing, without its tile.
pub struct Missing {
    pub is_error: bool,
    pub said: Sentence,
}

/// Why the hub does not have a script.
#[derive(Clone, Copy, Debug)]
pub enum Why {
    Blocked,
    Failed(Reason),
    Held(Bound),
}

impl Missing {
    /// The script at `address`, which a page names, is not there; or `part` is not, which that one loads.
    pub fn script(address: &str, part: Option<&str>, why: Why, bounds: &Bounds) -> Self {
        let said = match (why, part) {
            (Why::Blocked, None) => say!("problem.library_blocked", address = address),
            (Why::Blocked, Some(part)) => say!("problem.library_part_blocked", part = part, address = address),
            (Why::Failed(reason), None) => say!("problem.library_not_had", address = address, reason = failed(reason, bounds)),
            (Why::Failed(reason), Some(part)) => say!("problem.library_part_not_had", part = part, address = address, reason = failed(reason, bounds)),
            (Why::Held(bound), None) => say!("problem.library_not_fetched", address = address, reason = held(bound, bounds)),
            (Why::Held(bound), Some(part)) => say!("problem.library_part_not_fetched", part = part, address = address, reason = held(bound, bounds)),
        };
        Self { is_error: !matches!(why, Why::Failed(Reason::Unreachable) | Why::Held(_)), said }
    }

    /// The hub does not serve what is at this address.
    pub(crate) fn not_served(address: &str, fault: Fault) -> Self {
        let reason = match fault {
            Fault::Version => say!("library.fault.version"),
            Fault::Kind => say!("library.fault.kind"),
            Fault::Form => say!("library.fault.form"),
            Fault::Query => say!("library.fault.query"),
            Fault::Built => say!("library.fault.built"),
        };
        // What is no script, such as a style sheet, a page mostly does without.
        Self { is_error: fault != Fault::Kind, said: say!("problem.library_not_served", address = address, reason = reason) }
    }

    /// The script loads more others than are followed.
    pub(crate) fn parts_cut(address: &str) -> Self {
        Self { is_error: false, said: say!("problem.library_parts_cut", address = address, n = PARTS_MOST) }
    }

    /// The page seems to put an address together while it runs.
    pub fn loose(host: CodeHost) -> Self {
        Self { is_error: false, said: say!("problem.library_loose", host = host.name()) }
    }
}

fn failed(reason: Reason, bounds: &Bounds) -> Sentence {
    match reason {
        Reason::Missing => say!("library.reason.missing"),
        Reason::TooLarge => say!("library.reason.too_large", n = megabytes(bounds.script as i64)),
        Reason::Redirect => say!("library.reason.redirect"),
        Reason::Refused => say!("library.reason.refused"),
        Reason::Status => say!("library.reason.status"),
        Reason::Unreachable => say!("library.reason.unreachable"),
    }
}

fn held(bound: Bound, bounds: &Bounds) -> Sentence {
    match bound {
        Bound::Kept => say!("library.bound.account", n = megabytes(bounds.own.kept.bytes)),
        Bound::Today => say!("library.bound.day"),
        Bound::HubKept => say!("library.bound.hub"),
        Bound::HubToday => say!("library.bound.hub_day"),
    }
}

fn megabytes(bytes: i64) -> i64 {
    (bytes + 512 * 1024) / (1024 * 1024)
}
