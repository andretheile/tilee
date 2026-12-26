//! What whoever runs the server has to say to everybody: the privacy notice, the imprint and the terms of use. Each is a
//! file, which is read once at the start and shown as it is written.

use std::fs::File;
use std::io::Read as _;

use axum::response::Json;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::Value;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::typed::{Methods, get};
use tilee_kit::{Answer, Refusal, Routes, Who};
use tilee_rules::hash::sha256;
use tilee_storage::Choices;

use crate::entry::Entry;

/// A file may have at most so many bytes.
const MOST: u64 = 256 * 1024;
pub(crate) const NO_TERMS: &str = "this server has no terms of use (TERMS_FILE)";

#[derive(Clone, Debug, Serialize, JsonSchema)]
#[schemars(rename = "OperatorText")]
struct Text {
    /// In Markdown.
    text: String,
}

#[derive(Clone, Debug, Serialize, JsonSchema)]
struct Terms {
    /// In Markdown.
    text: String,
    /// What somebody who accepts them sends back, so that it is this text that they accept.
    hash: String,
}

/// Which of them there are.
#[derive(Debug, Default)]
pub(crate) struct Texts {
    pub privacy: bool,
    pub imprint: bool,
    /// The hash of the terms, if there are any.
    pub terms: Option<String>,
}

/// Why somebody is to be told of the terms of use.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "TermsToAccept")]
pub(crate) enum ToAccept {
    /// They never accepted any.
    New,
    /// They accepted others than there are now.
    Changed,
}

impl Texts {
    /// The hash of the terms, if this person has yet to accept them, and why.
    pub(crate) fn to_accept(&self, person: &Choices) -> Option<(&str, ToAccept)> {
        let terms = self.terms.as_deref()?;
        match &person.terms {
            Some(accepted) if accepted.hash == terms => None,
            Some(_) => Some((terms, ToAccept::Changed)),
            None => Some((terms, ToAccept::New)),
        }
    }
}

/// The routes that show them, and which there are.
pub(crate) fn read(env: &Env) -> Result<(Routes, Texts), Wrong> {
    let read = |setting| env.get(setting).map(|file| read_file(setting, file)).transpose();
    let (privacy, imprint, terms) = (read("PRIVACY_FILE")?, read("IMPRINT_FILE")?, read("TERMS_FILE")?);
    let texts = Texts { privacy: privacy.is_some(), imprint: imprint.is_some(), terms: terms.as_ref().map(|(_, hash)| hash.clone()) };
    let only = |text: Option<(String, String)>| text.map(|(text, _)| Text { text });
    let routes = Routes::new()
        .at("/api/privacy", Who::ANYBODY, shows(only(privacy), "no_privacy", "this server has no privacy notice (PRIVACY_FILE)"))
        .at("/api/imprint", Who::ANYBODY, shows(only(imprint), "no_imprint", "this server has no imprint (IMPRINT_FILE)"))
        .at("/api/terms", Who::ANYBODY, shows(terms.map(|(text, hash)| Terms { text, hash }), "no_terms", NO_TERMS));
    Ok((routes, texts))
}

/// Shows it to everybody, or says that there is none.
fn shows<T: Clone + Serialize + JsonSchema + Send + Sync + 'static>(it: Option<T>, none: &'static str, message: &'static str) -> Methods {
    get(async move || it.map(Json).ok_or_else(|| Refusal::missing(none, message)))
}

impl Entry {
    /// What is kept of the terms of use that somebody accepts, who sends the hash of the text that their page showed: nothing
    /// on a server that has none.
    pub fn accepts(&self, sent: &Value) -> Answer<Option<String>> {
        let Some(terms) = &self.texts.terms else { return Ok(None) };
        let is_hash = |sent: &&str| sent.len() == 64 && sent.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
        match sent.as_str().filter(is_hash) {
            Some(sent) if sent == terms => Ok(Some(terms.clone())),
            Some(_) => {
                Err(Refusal::conflict("terms_changed", "the terms of use changed after the page loaded them: nothing was kept; load them again (GET /api/terms) and accept those"))
            }
            None => Err(Refusal::invalid("terms_required", "this server has terms of use: they are accepted with \"terms\", the hash GET /api/terms gives with their text")),
        }
    }
}

/// What is in it, and the hash of that.
fn read_file(setting: &str, file: &str) -> Result<(String, String), Wrong> {
    let mut bytes = Vec::new();
    let read = File::open(file).and_then(|open| open.take(MOST + 1).read_to_end(&mut bytes));
    read.map_err(|error| Wrong(format!("{setting} {file} cannot be read by the hub's user ({error})")))?;
    if bytes.len() as u64 > MOST {
        return Err(Wrong(format!("{setting} {file} has more than 256 KB")));
    }
    // The hash is of the file as it is, as it was for everybody who accepted it so far.
    Ok((String::from_utf8_lossy(&bytes).into_owned(), sha256(&bytes)))
}
