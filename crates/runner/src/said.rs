//! What the runner says to a person: each sentence with its code, from which the page makes its own in its language.
//!
//! How to add one: give it a code under the heading of its part, make it with [`say!`], and add the page's sentence for
//! the code, with its German, in `shell/src/i18n/said-table.ts` and `de.ts`.

use tilee_rules::said::Table;

pub const RUNNER: Table = tilee_rules::table! {
    // --- Secrets -----------------------------------------------------------------------------------
    "secret.not_stored": "The value of {name} was not stored: {reason}.",
    "secret.value_empty": "the value is empty",
    "secret.value_too_large": "the value is larger than 8 KB",
    "secret.value_nul": "the value contains a NUL character",
    "secret.not_decrypted": "The value of {name} could not be decrypted with this workspace's key, which changes when the workspace restarts. Reload the page and enter it again.",
    "secret.not_set": "{name} was not set.",
    "secret.too_many": "This workspace keeps at most {n} secrets; delete one first. Nothing was stored.",
};

/// One of the runner's sentences: `say!("secret.not_set", name = name)`.
macro_rules! say {
    ($code:literal $(, $name:ident = $value:expr)* $(,)?) => {
        tilee_rules::sentence!($crate::said::RUNNER, $code $(, $name = $value)*)
    };
}
pub(crate) use say;
