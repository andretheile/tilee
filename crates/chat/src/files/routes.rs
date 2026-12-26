//! What pages ask of files, and the workspaces that fetch them.

use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{Json, Response};
use axum::routing;
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::{Reading, Source};
use tilee_kit::typed::{Body, get, post};
use tilee_kit::{Answer, Caller, Refusal, Routes, Sent, Who};
use tilee_rules::passed_files::ATTACHED_PER_MESSAGE;
use tilee_rules::text::{code_points, spaced, trim};
use tilee_rules::triggers::{Id, Upload};
use tilee_workspaces::Why;

use crate::Chat;
use crate::message::Attachment;

/// How long a name and a type may be.
const NAME: usize = 255;
const KIND: usize = 100;
/// Enough for the largest file on a slow phone.
const WHOLE: Duration = Duration::from_secs(15 * 60);

pub(crate) fn routes(chat: &Chat) -> Routes {
    Routes::new()
        .at("/api/chat/uploads", Who::PERSON, get(state).with_state(chat.clone()))
        .at("/api/chat/uploads", Who::PERSON, routing::post(receive).with_state(chat.clone()))
        .at("/api/workspace/uploads/{id}", Who::WORKSPACE, routing::get(fetch).delete(fetched).with_state(chat.clone()))
        .at("/api/widgets/{tile}/intake", Who::PERSON, post(has_read).with_state(chat.clone()))
}

impl Chat {
    /// Why the account can attach no files now. They may wait for a workspace that sleeps.
    async fn refuses_files(&self, account: &str) -> Answer<Option<Refusal>> {
        let refusal = self.files.refusal(account).await?;
        let is_away = !self.workspaces.is_there(account) && !self.workspaces.sleeps(account);
        Ok(refusal.or_else(|| is_away.then(|| Refusal::conflict("workspace_offline", "your workspace is offline; files can be attached once it is running again"))))
    }
}

/// Whether files can be attached, and how many.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "Uploads")]
struct Room {
    available: bool,
    max_file_bytes: u64,
    /// With one message.
    max_files: usize,
    max_waiting_bytes: u64,
    /// Why none can.
    #[schemars(with = "Option<NoFiles>")]
    reason: Option<String>,
    /// What waits for the workspace now.
    waiting_bytes: u64,
}

/// The codes with which a file is refused before it comes.
#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(inline, rename_all = "snake_case")]
enum NoFiles {
    NotProtected,
    NoFileSpace,
    OverAllowance,
    WorkspaceOffline,
}

async fn state(State(chat): State<Chat>, caller: Caller) -> Answer<Json<Room>> {
    let refusal = chat.refuses_files(&caller.account).await?;
    let files = chat.files.clone();
    let waiting_bytes = chat.kit.look(&caller.account, move |own| files.waiting_of(own)).await?;
    Ok(Json(Room {
        available: refusal.is_none(),
        max_file_bytes: chat.files.most,
        max_files: ATTACHED_PER_MESSAGE,
        max_waiting_bytes: chat.files.waiting,
        reason: refusal.map(|refusal| refusal.code().to_owned()),
        waiting_bytes,
    }))
}

/// Takes a file for a message that is still to come.
async fn receive(State(chat): State<Chat>, caller: Caller, headers: HeaderMap, sent: Sent) -> Answer<(StatusCode, Json<Attachment>)> {
    if let Some(refusal) = chat.refuses_files(&caller.account).await? {
        return Err(refusal);
    }
    let said = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let name = said("x-upload-name").and_then(name).ok_or_else(|| {
        let why = "send the file's name, percent-encoded, in X-Upload-Name (at most 255 characters)";
        Refusal::invalid("invalid_name", why)
    })?;
    let kind = kind(said(header::CONTENT_TYPE.as_str()).unwrap_or_default());
    // The message that comes with it waits for the workspace, and the file does not.
    let (wakes, account) = (chat.workspaces.clone(), caller.account.clone());
    chat.kit.work.stay(async move { _ = wakes.wake(&account, Why::Upload).await });

    let most = usize::try_from(chat.files.most).unwrap_or(usize::MAX);
    let not_whole = |refusal: Refusal| match refusal.code() {
        "payload_too_large" => chat.files.too_large(),
        "invalid_body" => Refusal::invalid("upload_incomplete", "the file did not arrive whole; attach it again"),
        _ => refusal,
    };
    let size = sent.at_most(most) as u64;
    let mut parts = sent.within(chat.kit.tuning.wait("upload", WHOLE)).parts(most).map_err(not_whole)?;
    let mut arriving = chat.files.expect(&caller.account, size).await?;
    while let Some(part) = parts.next().await.map_err(not_whole)? {
        arriving.write(&part).await?;
    }
    let arrived = arriving.whole().await?;
    let file = chat.kit.change_as(&caller, move |own| arrived.keep(own, name, kind)).await?;
    Ok((StatusCode::CREATED, Json(file)))
}

/// The name of a file on one line, if it has one.
fn name(sent: &str) -> Option<String> {
    let name = percent_decode_str(sent).decode_utf8().ok()?;
    let name = spaced(&name, |c| c.is_ascii_control());
    let name = trim(&name);
    (!name.is_empty() && code_points(name) <= NAME).then(|| name.to_owned())
}

/// The type of a file as its browser named it, without what may stand behind it.
fn kind(sent: &str) -> String {
    let kind = sent.split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
    let is_word = |word: &str| {
        let is_plain = |byte: u8| byte.is_ascii_alphanumeric();
        word.bytes().next().is_some_and(is_plain) && word.bytes().all(|byte| is_plain(byte) || b"!#$&^_.+-".contains(&byte))
    };
    let is_kind = kind.len() <= KIND && kind.split_once('/').is_some_and(|(kind, of)| is_word(kind) && is_word(of));
    if is_kind { kind } else { "application/octet-stream".to_owned() }
}

/// Which file a tile is to read: one of the two.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "IntakeWanted")]
struct Asked {
    /// The id of one that was attached for that.
    upload: Option<String>,
    /// It read the file of this before, and is to read it again.
    proposal: Option<i64>,
}

/// Has a tile read a file by itself, which is attached for that and goes with no message.
async fn has_read(State(chat): State<Chat>, caller: Caller, Path(tile): Path<String>, sent: Body<Asked>) -> Answer<(StatusCode, Json<Reading>)> {
    let Asked { upload, proposal } = sent.json(1024).await?;
    if upload.is_some() == proposal.is_some() {
        let why = "expected { \"upload\" }, a file attached before, or { \"proposal\" }, one to be read again";
        return Err(Refusal::invalid("invalid_body", why));
    }
    let source = async {
        if let Some(refusal) = chat.refuses_files(&caller.account).await? {
            return Err(refusal);
        }
        if let Some(proposal) = proposal {
            return Ok(Source::Proposal(proposal));
        }
        let id = upload.unwrap_or_default();
        let files = chat.files.clone();
        let unsent = chat.kit.look(&caller.account, move |own| Ok(files.get(own, &id)?.filter(|upload| upload.message.is_none()))).await?;
        let gone = || Refusal::missing("unknown_upload", "this file is no longer here; choose it again");
        let Attachment { id, name, size, kind, .. } = unsent.ok_or_else(gone)?.file;
        Ok(Source::Attached(Upload { id: Id::made(id), name, size, kind: Some(kind) }))
    };
    let reading = chat.boards.read_file(&caller.account, &tile, source).await?;
    Ok((StatusCode::ACCEPTED, Json(reading)))
}

fn unknown() -> Refusal {
    Refusal::missing("unknown_upload", "there is no such file waiting for this workspace")
}

/// Hands a file to the workspace.
async fn fetch(State(chat): State<Chat>, caller: Caller, Path(id): Path<String>, asked: HeaderMap) -> Answer<Response> {
    /// What stands in an address as it is.
    const PLAIN: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~').remove(b'*').remove(b'\'').remove(b'(').remove(b')');
    let files = chat.files.clone();
    let (Attachment { name, kind, .. }, place) = chat
        .kit
        .look(&caller.account, move |own| {
            let upload = files.get(own, &id)?.ok_or_else(unknown)?;
            Ok((upload.file, files.place(own.id(), &id)?))
        })
        .await?;
    let mut headers = HeaderMap::from_iter([
        (header::CONTENT_TYPE, HeaderValue::from_static("application/octet-stream")),
        (header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment")),
        (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        (header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
    ]);
    for (about, says) in [("x-upload-name", utf8_percent_encode(&name, PLAIN).to_string()), ("x-upload-type", kind)] {
        headers.insert(about, says.try_into().map_err(Refusal::broken)?);
    }
    tilee_web::send(&asked, &place, headers).await
}

/// The workspace has it.
async fn fetched(State(chat): State<Chat>, caller: Caller, Path(id): Path<String>) -> Answer<Json<Value>> {
    let files = chat.files.clone();
    let was_there = chat.kit.change_as(&caller, move |own| files.delete(own, &id)).await?;
    if was_there { Ok(Json(json!({ "ok": true }))) } else { Err(unknown()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_one_line_and_not_too_long() {
        assert_eq!(name("L%C3%A4ufe%20%E2%80%93%0D%0A M%C3%A4rz.csv").as_deref(), Some("Läufe –  März.csv"));
        assert_eq!(name(&"%C3%A4".repeat(255)).map(|name| name.chars().count()), Some(255));
        for sent in ["", "%20%00", "%E0%A4%A", &"n".repeat(256)] {
            assert_eq!(name(sent), None, "{sent}");
        }
    }

    #[test]
    fn a_type_is_two_words() {
        assert_eq!(kind("Text/CSV; charset=utf-8"), "text/csv");
        assert_eq!(kind("image/svg+xml"), "image/svg+xml");
        for sent in ["", "text", "text/", "/csv", "not a type<script>", "a/b/c", "text/.csv", &format!("a/{}", "b".repeat(100))] {
            assert_eq!(kind(sent), "application/octet-stream", "{sent}");
        }
    }
}
