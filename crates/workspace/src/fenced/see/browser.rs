//! A browser without a window and the pages in it, by Chrome's DevTools protocol over two pipes: one object of JSON
//! after the other, each with a zero byte at its end.
//!
//! The browser reaches nothing by itself, so whatever a page asks for is asked for here.

use std::collections::BTreeMap;
use std::io::{BufRead as _, BufReader, PipeReader, PipeWriter, Read as _, Write as _};

use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::Loaded;
use crate::fenced::MIB;
use crate::refusal::{Refusal, Result};

/// The most that it says at once, which is a picture.
const MESSAGE: u64 = 64 * MIB;
/// The number of a command whose answer nobody waits for.
const UNHEARD: u64 = 0;

/// Whoever knows what is at an address; None when nothing is.
pub(super) type Loads<'a> = Box<dyn FnMut(&str) -> Result<Option<Loaded>> + 'a>;

pub(super) struct Browser<'a> {
    to: PipeWriter,
    from: BufReader<PipeReader>,
    /// The number of the last command.
    last: u64,
    /// What came before somebody waited for it.
    answers: BTreeMap<u64, std::result::Result<Value, String>>,
    loads: Loads<'a>,
}

/// A page, by the name of its session.
pub(super) struct Page(String);

/// A command to a page, or without one to the browser.
pub(super) type Command<'a> = (Option<&'a Page>, &'static str, Value);

/// The answer to an evaluated expression.
const VALUE: &str = "/result/value";

impl<'a> Browser<'a> {
    pub fn new(to: PipeWriter, from: PipeReader, loads: Loads<'a>) -> Self {
        Self { to, from: BufReader::new(from), last: UNHEARD, answers: BTreeMap::new(), loads }
    }

    /// So many empty pages.
    pub fn pages(&mut self, count: usize) -> Result<Vec<Page>> {
        let made = self.all((0..count).map(|_| (None, "Target.createTarget", json!({ "url": "about:blank" }))))?;
        let attached = self.all(made.into_iter().map(|made| (None, "Target.attachToTarget", json!({ "targetId": made["targetId"], "flatten": true }))))?;
        let pages: Vec<Page> = attached.iter().map(|attached| read(attached, "/sessionId").map(Page)).collect::<Result<_>>()?;
        self.all(pages.iter().map(|page| (Some(page), "Page.enable", json!({}))))?;
        // From here on nothing that a page asks for goes past this.
        self.all(pages.iter().map(|page| (Some(page), "Fetch.enable", json!({}))))?;
        Ok(pages)
    }

    /// Gives all these commands at once, and answers when all are done.
    pub fn all<'b>(&mut self, commands: impl IntoIterator<Item = Command<'b>>) -> Result<Vec<Value>> {
        let sent = commands.into_iter().map(|command| {
            self.last += 1;
            self.send(self.last, &command).map(|()| (self.last, command.1))
        });
        let sent = sent.collect::<Result<Vec<_>>>()?;
        sent.into_iter().map(|(number, method)| self.answer(number).and_then(|answer| answer.map_err(|why| Refusal::new("not_drawn", format!("{method}: {why}"))))).collect()
    }

    pub fn one<T: DeserializeOwned>(&mut self, command: Command<'_>, what: &str) -> Result<T> {
        read(&self.all([command])?[0], what)
    }

    /// Has a script worked out in all these pages, each in the page itself, and answers once all their promises are kept.
    pub fn work_out<'b, T: DeserializeOwned>(&mut self, scripts: impl IntoIterator<Item = (&'b Page, String)>) -> Result<Vec<T>> {
        let evaluate = |(page, script): (&'b Page, String)| (Some(page), "Runtime.evaluate", json!({ "expression": script, "awaitPromise": true, "returnByValue": true }));
        self.all(scripts.into_iter().map(evaluate))?.iter().map(|done| read(done, VALUE)).collect()
    }

    /// The same in the one frame of each page, beside its own scripts, which cannot change what this one uses.
    pub fn work_out_inside<'b, T: DeserializeOwned>(&mut self, scripts: impl IntoIterator<Item = (&'b Page, String)>) -> Result<Vec<T>> {
        let (pages, scripts): (Vec<&Page>, Vec<String>) = scripts.into_iter().unzip();
        let trees = self.all(pages.iter().map(|page| (Some(*page), "Page.getFrameTree", json!({}))))?;
        let worlds = pages.iter().zip(&trees).map(|(page, tree)| {
            let frame = tree.pointer("/frameTree/childFrames/0/frame/id");
            (Some(*page), "Page.createIsolatedWorld", json!({ "frameId": frame, "worldName": "tilee" }))
        });
        let worlds = self.all(worlds)?;
        let scripts = pages.into_iter().zip(&worlds).zip(scripts).map(|((page, world), script)| {
            let context = &world["executionContextId"];
            (Some(page), "Runtime.evaluate", json!({ "expression": script, "contextId": context, "awaitPromise": true, "returnByValue": true }))
        });
        self.all(scripts)?.iter().map(|done| read(done, VALUE)).collect()
    }

    fn send(&mut self, number: u64, (page, method, params): &Command<'_>) -> Result<()> {
        let mut message = json!({ "id": number, "method": method, "params": params });
        if let Some(Page(session)) = page {
            message["sessionId"] = json!(session);
        }
        let mut line = serde_json::to_vec(&message).map_err(std::io::Error::from)?;
        line.push(0);
        self.to.write_all(&line).map_err(|_| gone())
    }

    fn answer(&mut self, number: u64) -> Result<std::result::Result<Value, String>> {
        loop {
            if let Some(answer) = self.answers.remove(&number) {
                return Ok(answer);
            }
            self.hear()?;
        }
    }

    fn hear(&mut self) -> Result<()> {
        let mut line = Vec::new();
        (&mut self.from).take(MESSAGE).read_until(0, &mut line)?;
        if line.pop() != Some(0) {
            return Err(gone());
        }
        let mut message: Value = serde_json::from_slice(&line).map_err(std::io::Error::from)?;
        if let Some(number) = message["id"].as_u64() {
            let answer = match message["error"]["message"].as_str() {
                Some(why) => Err(why.to_owned()),
                None => match message.pointer("/result/exceptionDetails") {
                    Some(thrown) => Err(thrown.pointer("/exception/description").unwrap_or(thrown).to_string()),
                    None => Ok(message["result"].take()),
                },
            };
            if number != UNHEARD {
                self.answers.insert(number, answer);
            }
            return Ok(());
        }
        match message["method"].as_str() {
            Some("Fetch.requestPaused") => {
                let page = Page(read(&message, "/sessionId")?);
                let request = &message["params"]["requestId"];
                let answer = match (self.loads)(&read::<String>(&message, "/params/request/url")?)? {
                    Some(Loaded { headers, body }) => {
                        let headers: Vec<Value> = headers.iter().map(|(name, value)| json!({ "name": name, "value": value })).collect();
                        ("Fetch.fulfillRequest", json!({ "requestId": request, "responseCode": 200, "responseHeaders": headers, "body": body }))
                    }
                    None => ("Fetch.failRequest", json!({ "requestId": request, "errorReason": "BlockedByClient" })),
                };
                // The page may have gone on without it.
                self.send(UNHEARD, &(Some(&page), answer.0, answer.1))
            }
            Some("Inspector.targetCrashed" | "Target.targetCrashed") => Err(Refusal::new("not_drawn", "the tile's page took more than a page may, and was ended")),
            _ => Ok(()),
        }
    }
}

fn gone() -> Refusal {
    Refusal::new("not_drawn", "the browser ended")
}

fn read<T: DeserializeOwned>(answer: &Value, what: &str) -> Result<T> {
    let found = answer.pointer(what).cloned().unwrap_or_default();
    T::deserialize(found).map_err(|error| Refusal::new("not_drawn", format!("the browser's answer has no {what}: {error}")))
}
