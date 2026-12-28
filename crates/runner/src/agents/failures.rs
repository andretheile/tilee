//! Why a run has no answer, for its person: what the CLI says went wrong, or how its program ended when it says nothing.
//!
//! Two reasons are told from all others, because the person can do something about them: nobody is signed in, and the account
//! has nothing left for now. Most CLIs say these only in a text of the vendor's, which is looked through for the words of it.

use std::sync::LazyLock;

use regex::{RegexSet, RegexSetBuilder};
use serde_json::Value;
use tilee_rules::agents::{Agent, ErrorKind, RunError};
use tilee_rules::said::Sentence;
use tilee_rules::text::{line, trim};
use tilee_workspace::refusal::Refusal;

use super::heard::Wrong;
use crate::said::say;
use crate::users::signal;

/// The hub takes a message of so many characters.
const MESSAGE: usize = 500;
/// So much of it is what the program printed.
const PRINTED: usize = 400;
/// Its last lines say why it ended.
const LINES: usize = 3;

static SIGNED_OUT: LazyLock<RegexSet> = LazyLock::new(|| {
    words(&[
        r"not logged in",
        r"please (run )?/?log ?in",
        r"log ?in again",
        r"re-?authenticate",
        r"failed to authenticate",
        r"authentication (failed|required|error)",
        r"not authenticated",
        r"login (has )?expired",
        r"login reached its time limit",
        r"oauth (access )?token (has expired|is invalid|revoked|expired)",
        r"invalid api key",
        r"(access|refresh) token (could not be refreshed|has expired|expired|is invalid)",
        r"\bunauthori[sz]ed\b",
        r"(api error|status|http)\W{0,3}(401|403)\b",
        r"your account is on hold",
        r"sign ?in (again|required)",
    ])
});
static USED_UP: LazyLock<RegexSet> = LazyLock::new(|| {
    words(&[
        r"hit your [\w' ]{0,40}limit",
        r"usage limit",
        r"spend limit",
        r"rate[ _-]?limit",
        r"too many requests",
        r"\boverloaded\b",
        r"(api error|status|http)\W{0,3}(429|529)\b",
        r"credit balance (is )?too low",
        r"exceeded your (current )?quota",
        r"insufficient[_ ]quota",
        r"quota exceeded",
        r"resource[_ ]exhausted",
        r"out of credits",
    ])
});

fn words(patterns: &[&str]) -> RegexSet {
    RegexSetBuilder::new(patterns).case_insensitive(true).build().unwrap()
}

/// What a text says clearly enough.
pub fn kind_in(text: &str) -> Option<ErrorKind> {
    if SIGNED_OUT.is_match(text) {
        return Some(ErrorKind::Auth);
    }
    USED_UP.is_match(text).then_some(ErrorKind::RateLimit)
}

/// What the status of a vendor's answer says.
pub fn kind_of_status(status: &Value) -> Option<ErrorKind> {
    match status.as_u64()? {
        401 | 403 => Some(ErrorKind::Auth),
        429 | 529 => Some(ErrorKind::RateLimit),
        _ => None,
    }
}

/// What the CLI says went wrong. `errors` is what it printed beside.
pub fn said(Wrong { kind, message: Sentence { text, said } }: Wrong, errors: &str) -> RunError {
    let kind = kind.or_else(|| kind_in(&text)).or_else(|| kind_in(errors)).unwrap_or(ErrorKind::Crash);
    RunError { kind, message: line(&text, MESSAGE), message_said: said }
}

/// It ended without a word of what came of it. `said` is what it had said until then.
pub fn ended(agent: Agent, exit: i32, errors: &str, said: &str) -> RunError {
    let kind = kind_in(errors).or_else(|| kind_in(said)).unwrap_or(ErrorKind::Crash);
    let agent = agent.label();
    let lines: Vec<_> = trim(errors).lines().collect();
    let output = line(&lines[lines.len().saturating_sub(LINES)..].join(" "), PRINTED);
    let sentence = match (exit, output.is_empty()) {
        (..0, true) => say!("run.cli_signal", agent = agent, signal = signal(exit)),
        (..0, false) => say!("run.cli_signal_output", agent = agent, signal = signal(exit), output = output),
        (0, true) => say!("run.cli_no_result", agent = agent),
        (0, false) => say!("run.cli_no_result_output", agent = agent, output = output),
        (_, true) => say!("run.cli_exit", agent = agent, code = exit.to_string()),
        (_, false) => say!("run.cli_exit_output", agent = agent, code = exit.to_string(), output = output),
    };
    RunError::new(kind, sentence)
}

/// Its program did not start, or whoever started it is gone.
pub fn not_started(agent: Agent, program: &str, refusal: &Refusal) -> RunError {
    let agent = agent.label();
    RunError::new(
        ErrorKind::Crash,
        if refusal.is("ENOENT") {
            say!("run.cli_missing", agent = agent, command = program)
        } else {
            say!("run.cli_not_started", agent = agent, error = line(&refusal.to_string(), PRINTED))
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_of_the_vendors_says_what_its_person_can_do() {
        for text in ["You are Not logged in · Please run /login", "API Error: 401", "OAuth token has expired", "HTTP 403", "unauthorised"] {
            assert_eq!(kind_in(text), Some(ErrorKind::Auth), "{text}");
        }
        for text in ["You've hit your weekly limit", "status 429", "Overloaded", "RESOURCE_EXHAUSTED", "rate_limit_error"] {
            assert_eq!(kind_in(text), Some(ErrorKind::RateLimit), "{text}");
        }
        for text in ["", "It took 401 seconds.", "the limit of a function", "status 4290"] {
            assert_eq!(kind_in(text), None, "{text}");
        }
        assert_eq!([401, 529, 500].map(|status| kind_of_status(&status.into())), [Some(ErrorKind::Auth), Some(ErrorKind::RateLimit), None]);
    }

    #[test]
    fn a_program_that_says_nothing_is_told_by_its_end() {
        let ended = |exit, errors: &str| ended(Agent::Codex, exit, errors, "").message;
        assert_eq!(ended(0, " \n"), "ChatGPT ended without a result");
        assert_eq!(ended(3, "one\ntwo\nthree\nfour\n"), "ChatGPT exited with code 3: two three four");
        assert_eq!(ended(-9, ""), "ChatGPT was stopped by SIGKILL");
        let long = super::ended(Agent::Codex, 1, &"x".repeat(5000), "");
        assert!(long.message.chars().count() < MESSAGE && long.message_said.is_some());
    }

    #[test]
    fn what_it_printed_beside_may_say_what_kind_it_is() {
        let wrong = |kind| Wrong::of(kind, "It did not work.");
        assert_eq!(said(wrong(None), "quota exceeded").kind, ErrorKind::RateLimit);
        assert_eq!(said(wrong(Some(ErrorKind::Auth)), "quota exceeded").kind, ErrorKind::Auth);
        assert_eq!(said(wrong(None), "").kind, ErrorKind::Crash);
    }
}
