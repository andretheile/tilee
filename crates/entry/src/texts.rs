//! What whoever runs the server has to say to everybody: the privacy notice, the imprint and the terms of use. Each is a
//! file, which is read once at the start and shown as it is written.

use std::fs::File;
use std::io::Read as _;

use axum::response::Json;
use axum::routing::get;
use serde::Serialize;
use serde_json::Value;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Refusal, Routes, Who};
use tilee_rules::hash::sha256;

use crate::entry::Entry;

/// A file may have at most so many bytes.
const MOST: u64 = 256 * 1024;

#[derive(Clone, Debug, Serialize)]
struct Text {
    text: String,
    /// Of the terms alone: what somebody who accepts them sends back, so that it is this text that they accept.
    #[serde(skip_serializing_if = "Option::is_none")]
    hash: Option<String>,
}

/// The routes that show them, and the hash of the terms if there are any.
pub(crate) fn read(env: &Env) -> Result<(Routes, Option<String>), Wrong> {
    let mut routes = Routes::new();
    let mut terms = None;
    for (id, setting, name) in [("privacy", "PRIVACY_FILE", "privacy notice"), ("imprint", "IMPRINT_FILE", "imprint"), ("terms", "TERMS_FILE", "terms of use")] {
        let mut text = env.get(setting).map(|file| read_file(setting, file)).transpose()?;
        if id == "terms" {
            terms = text.as_ref().and_then(|text| text.hash.clone());
        } else if let Some(text) = &mut text {
            text.hash = None;
        }
        let answer = async move || text.map(Json).ok_or_else(|| Refusal::missing(&format!("no_{id}"), format!("this server has no {name} ({setting})")));
        routes = routes.at(&format!("/api/{id}"), Who::ANYBODY, get(answer));
    }
    Ok((routes, terms))
}

impl Entry {
    /// What is kept of the terms of use that somebody accepts, who sends the hash of the text that their page showed: nothing
    /// on a server that has none.
    pub fn accepts(&self, sent: &Value) -> Answer<Option<String>> {
        let Some(terms) = &self.terms else { return Ok(None) };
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

fn read_file(setting: &str, file: &str) -> Result<Text, Wrong> {
    let mut bytes = Vec::new();
    let read = File::open(file).and_then(|open| open.take(MOST + 1).read_to_end(&mut bytes));
    read.map_err(|error| Wrong(format!("{setting} {file} cannot be read by the hub's user ({error})")))?;
    if bytes.len() as u64 > MOST {
        return Err(Wrong(format!("{setting} {file} has more than 256 KB")));
    }
    // The hash is of the file as it is, as it was for everybody who accepted it so far.
    Ok(Text { text: String::from_utf8_lossy(&bytes).into_owned(), hash: Some(sha256(&bytes)) })
}
