//! One request of the runner's, an object of JSON on a program's standard input, and its answer, one on standard
//! output.

use std::io::{BufRead, Read as _, Write as _};
use std::process::ExitCode;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::refusal::{Refusal, Result};

/// Why nothing came of a request, and what the programs that were to do it have said.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Failure {
    pub code: String,
    #[serde(rename = "error")]
    pub message: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub log: String,
}

impl From<Refusal> for Failure {
    fn from(refusal: Refusal) -> Self {
        Self { code: refusal.code, message: refusal.message, log: String::new() }
    }
}

/// Does what is asked, in a request of at most `most` bytes. The answer has the field `ok`.
pub(crate) fn answer<T: DeserializeOwned, A: Serialize, E: Into<Failure>>(most: u64, does: impl FnOnce(T) -> Result<A, E>) -> ExitCode {
    say(read(most).map_err(Failure::from).and_then(|request| does(request).map_err(Into::into)))
}

/// Writes the answer.
pub(crate) fn say(answer: Result<impl Serialize, Failure>) -> ExitCode {
    #[derive(Serialize)]
    struct Answer<T> {
        ok: bool,
        #[serde(flatten)]
        answer: T,
    }
    let (answer, code) = match answer {
        Ok(answer) => (serde_json::to_string(&Answer { ok: true, answer }), ExitCode::SUCCESS),
        Err(failure) => (serde_json::to_string(&Answer { ok: false, answer: failure }), ExitCode::FAILURE),
    };
    match answer.map(|answer| writeln!(std::io::stdout(), "{answer}")) {
        Ok(Ok(())) => code,
        _ => ExitCode::FAILURE,
    }
}

fn read<T: DeserializeOwned>(most: u64) -> Result<T> {
    let mut request = Vec::new();
    std::io::stdin().take(most + 1).read_to_end(&mut request)?;
    parse(&request, most)
}

/// One of several, each of which is a line.
pub(crate) fn read_line<T: DeserializeOwned>(from: &mut impl BufRead, most: u64) -> Result<T> {
    let mut line = Vec::new();
    from.take(most + 1).read_until(b'\n', &mut line)?;
    parse(&line, most)
}

fn parse<T: DeserializeOwned>(request: &[u8], most: u64) -> Result<T> {
    if request.len() as u64 > most {
        return Err(Refusal::new("bad_request", format!("the request is larger than {} KB", most / 1024)));
    }
    serde_json::from_slice(request).map_err(|error| Refusal::new("bad_request", format!("the request cannot be read: {error}")))
}
