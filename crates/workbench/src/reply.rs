//! What a runner answers to a question that has an answer of its own form.

use serde::de::{DeserializeOwned, Error as _};
use serde::{Deserialize, Deserializer};
use serde_json::value::RawValue;
use tilee_rules::text::one_line;

/// A `T`, or `{ "error": … }` with why there is none.
pub(crate) struct Reply<T, E>(pub Result<T, E>);

impl<'de, T: DeserializeOwned, E: DeserializeOwned> Deserialize<'de> for Reply<T, E> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Error<E> {
            error: E,
        }
        let said = Box::<RawValue>::deserialize(from)?;
        if let Ok(Error { error }) = serde_json::from_str(said.get()) {
            return Ok(Self(Err(error)));
        }
        serde_json::from_str(said.get()).map(|answer| Self(Ok(answer))).map_err(D::Error::custom)
    }
}

/// Why there is no answer, where only a person reads it.
#[derive(Deserialize)]
#[serde(from = "Said")]
pub(crate) struct Failure {
    pub code: String,
    /// [In short](in_short).
    pub message: String,
}

/// What a workspace says of why: on one line, and not longer than a sentence or two.
pub(crate) fn in_short(message: &str) -> String {
    one_line(message, 400)
}

#[derive(Deserialize)]
struct Said {
    code: String,
    message: String,
}

impl From<Said> for Failure {
    fn from(Said { code, message }: Said) -> Self {
        Self { code, message: in_short(&message) }
    }
}
