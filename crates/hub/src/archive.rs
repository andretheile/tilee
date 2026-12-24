//! An account's archive, for `scripts/export-workspace` and `scripts/import-workspace`: writing `hub.json`, saying what an
//! import of one would do, and doing it.
//!
//! What is in it is each area's own business ([`tilee_kit::archive`]). Here is what holds for the whole: which accounts can
//! have one, whose it is, and what may be believed of it. An archive is only believed as far as this server signed it: then
//! it brings everything back as it was. Whatever else it says, and wherever it is from, it is a copy that lets nobody in.

use std::fs;
use std::io::{self, Write as _};
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_kit::archive::{About, Archive, Archived, How, Item, Read, With};
use tilee_kit::secrets::{is_same, random_id};
use tilee_kit::{Answer, Commands, Everyone, Failed, Kit, Order, Refusal, Time};
use tilee_rules::Language;
use tilee_rules::addresses::Handle;
use tilee_rules::clock::Zone;
use tilee_storage::{Profile, WorkspaceMode, is_account};

/// The form of `hub.json`.
const VERSION: u64 = 2;
/// The most of a manifest that is read.
const MANIFEST: usize = 1024 * 1024;
/// What signs a manifest, as the archive names it: the hub's secret, for this alone.
const KEY: &str = "workspace archives v1";
const KEY_NAME: &str = "hub-secret/workspace-archives-v1";

pub(crate) fn commands() -> Commands {
    Commands::new()
        .at(
            "export-account <handle> [--with-tokens] [--with-logins]",
            "The account's rows of its workspace's content as hub.json on standard output (scripts/export-workspace runs it). --with-tokens and --with-logins are for an archive that is \
             encrypted.",
            export,
        )
        .at("archive-target <handle>", "What an account is, as JSON, for scripts/export-workspace and scripts/import-workspace.", target)
        .at(
            "import-account <handle> [--replace] [--check-only] [--framed] [--opened-encrypted] [--keep-since <time>]",
            "Check hub.json from standard input, and write it into the account (scripts/import-workspace runs it). With --check-only it says what would be done, and changes nothing.",
            import,
        )
        .at("archive-mac", "This server's signature of an archive's manifest from standard input (scripts/export-workspace runs it).", sign)
}

/// All that an archive has.
fn whole() -> Archive {
    Archive::new().with::<Owner>().and(crate::areas::archive())
}

/// Whose archive it is. Everybody knows the fields beside those of the areas.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Owner {
    account: Whose,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Whose {
    /// The account, not only its handle: a handle that was given up and taken again is another account.
    id: String,
    handle: String,
    created_at: String,
    timezone: Option<String>,
    language: Option<Language>,
}

impl Archived for Owner {
    const FIELDS: &'static [&'static str] = &["account"];

    fn take_between(&mut self, everyone: &Everyone<'_>, account: &str, _: With) -> Answer<()> {
        let missing = || Refusal::missing("not_found", "there is no such account");
        let Profile { id, handle, created_at, .. } = everyone.account(account)?.ok_or_else(missing)?;
        let choices = everyone.choices(account)?.ok_or_else(missing)?;
        let timezone = choices.timezone.filter(|name| Zone::named(name).is_some());
        self.account = Whose { id, handle, created_at, timezone, language: choices.language.and_then(|language| language.parse().ok()) };
        Ok(())
    }

    fn is_right(&self) -> Result<(), String> {
        let Whose { id, handle, created_at, timezone, .. } = &self.account;
        if !is_account(id) {
            return Err("account.id: not the number of an account".into());
        }
        if Handle::try_from(handle.as_str()).is_err() {
            return Err("account.handle: not a handle".into());
        }
        if created_at.parse::<Time>().is_err() {
            return Err("account.createdAt: not a time as the hub writes one".into());
        }
        if timezone.as_ref().is_some_and(|name| Zone::named(name).is_none()) {
            return Err("account.timezone: not a time zone".into());
        }
        Ok(())
    }

    fn put_between(&self, everyone: &Everyone<'_>, how: &How) -> Answer<()> {
        Ok(everyone.restore_choices(&how.account, self.account.language, self.account.timezone.as_deref())?)
    }
}

/// What is around the areas' fields.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Head {
    version: Value,
    exported_at: Time,
    server: String,
    with_tokens: bool,
    with_logins: bool,
}

/// A file that was read, and that an export has written as far as its form can say.
struct File {
    head: Head,
    owner: Whose,
    read: Read,
}

impl File {
    fn read(text: &[u8]) -> Result<Self, Failed> {
        let wrong = |why: String| Failed::Because(format!("hub.json: {why}"));
        let file: Value = serde_json::from_slice(text).map_err(|_| Failed::because("hub.json is not JSON"))?;
        let Value::Object(mut file) = file else { return Err(Failed::because("hub.json must be a JSON object")) };
        let version = file.get("version").cloned().unwrap_or_default();
        if version != VERSION {
            return Err(Failed::Because(format!("hub.json has the version {version}; this hub knows {VERSION}")));
        }
        let mut head = Map::new();
        for name in ["version", "exportedAt", "server", "withTokens", "withLogins"] {
            head.extend(file.remove_entry(name));
        }
        let head: Head = serde_json::from_value(Value::Object(head)).map_err(|error| wrong(error.to_string()))?;
        if !is_server_id(&head.server) {
            return Err(wrong("server: not a server id".into()));
        }
        let Owner { account: owner } = serde_json::from_value(json!({ "account": file.get("account") })).map_err(|error| wrong(format!("account: {error}")))?;
        let file = Self { read: whole().read(file).map_err(wrong)?, head, owner };
        file.read.fits(file.with()).map_err(|why| wrong(why.into()))?;
        Ok(file)
    }

    fn with(&self) -> With {
        With { tokens: self.head.with_tokens, logins: self.head.with_logins }
    }
}

/// This server, as its archives name it: drawn once, no secret, and nothing else is said of the server by it.
fn server_id(data: &Path) -> io::Result<String> {
    let file = data.join("server-id");
    let made = random_id().replace('-', "");
    match fs::OpenOptions::new().write(true).create_new(true).mode(0o644).open(&file) {
        Ok(mut new) => {
            writeln!(new, "{made}")?;
            return Ok(made);
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let kept = fs::read_to_string(&file)?.trim().to_owned();
    let damaged = || io::Error::new(io::ErrorKind::InvalidData, format!("{} does not hold a server id (32 hexadecimal characters); remove it to draw a new one", file.display()));
    if is_server_id(&kept) { Ok(kept) } else { Err(damaged()) }
}

fn is_server_id(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// An archive is of a workspace that this server runs. While the hub's board still waits for the workspace, it is in
/// neither place whole: an export would leave it out, and the workspace would put it over an import.
async fn can_have_one(kit: &Kit, account: &Profile) -> Result<(), Failed> {
    let handle = &account.handle;
    match account.workspace_mode {
        WorkspaceMode::Hub => {
            return Err(Failed::Because(format!(
                "\"{handle}\" has no workspace to archive: its board lives on the hub, and an archive is of a workspace; an archive of such an account, or an import into it, is not built"
            )));
        }
        WorkspaceMode::Byo => {
            return Err(Failed::Because(format!(
                "\"{handle}\" has its workspace on the person's own machine; an archive of such an account is not built, and nothing was changed"
            )));
        }
        WorkspaceMode::Provisioned => {}
    }
    if waits(kit, account).await? {
        return Err(Failed::Because(format!(
            "the board of \"{handle}\" waits to be handed over from the hub to its workspace: an archive now would leave that board out, or have it put over the archive's; try again once \
             the workspace has taken it, or end the wait with hub admin end-handover {handle}, which keeps the hub's board for the person"
        )));
    }
    Ok(())
}

async fn waits(kit: &Kit, account: &Profile) -> Answer<bool> {
    let id = account.id.clone();
    kit.look_at_all(move |everyone| Ok(everyone.moving(&id)?.handover.is_some())).await
}

fn object(pairs: impl IntoIterator<Item = (&'static str, impl Into<Value>)>) -> Value {
    pairs.into_iter().map(|(name, value)| (name.to_owned(), value.into())).collect::<Map<_, _>>().into()
}

async fn export(mut order: Order) -> Result<(), Failed> {
    let with = With { tokens: order.takes("--with-tokens"), logins: order.takes("--with-logins") };
    let account = order.account().await?;
    can_have_one(&order.kit, &account).await?;
    let now = order.kit.clock.now();
    let head = Head {
        version: VERSION.into(),
        exported_at: now,
        server: server_id(&order.kit.settings.data_dir).map_err(|error| Failed::Because(error.to_string()))?,
        with_tokens: with.tokens,
        with_logins: with.logins,
    };
    let taken = whole().take(&order.kit, &account.id, with).await?;
    let Value::Object(mut file) = serde_json::to_value(&head).map_err(Refusal::broken)? else { return Err(Refusal::impossible("the head of an archive is an object").into()) };
    file.append(&mut taken.write()?);
    let text = Value::Object(file).to_string();
    // What an export writes, an import takes.
    if let Err(Failed::Because(why)) = File::read(text.as_bytes()) {
        return Err(Failed::Because(format!("the export of \"{}\" would not be taken by an import, so none was written: {why}", account.handle)));
    }
    let About { counts, told, stays, .. } = taken.about(with, now);
    let mut summary = object(told);
    summary["handle"] = account.handle.into();
    summary["accountCreatedAt"] = account.created_at.into();
    summary["server"] = head.server.into();
    summary["exportedAt"] = now.to_string().into();
    summary["counts"] = object(counts);
    summary["kept"] = object(stays);
    order.out(text);
    order.say(json!({ "summary": summary }));
    Ok(())
}

/// The largest `hub.json` that is read: what the data limit and the chat may hold.
fn most(kit: &Kit) -> u64 {
    (2 * kit.settings.data_limit + 256 * 1024 * 1024).min(500 * 1024 * 1024)
}

async fn target(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let kit = &order.kit;
    let has = whole().take(kit, &account.id, With::default()).await?.about(With::default(), kit.clock.now());
    order.out(json!({
        "handle": account.handle,
        "exists": true,
        "kind": account.kind,
        "workspaceMode": account.workspace_mode,
        "kept": object(has.stays),
        "handover": waits(kit, &account).await?,
        "hubContent": has.is_content,
        "server": server_id(&kit.settings.data_dir).map_err(|error| Failed::Because(error.to_string()))?,
        "dataLimitBytes": kit.settings.data_limit,
        "hubJsonMaxBytes": most(kit),
    }));
    Ok(())
}

/// What the archive says of itself, and what is said to be this server's signature of that.
struct Manifest {
    text: String,
    mac: Option<String>,
}

async fn import(mut order: Order) -> Result<(), Failed> {
    let (replaces, checks_only, is_framed) = (order.takes("--replace"), order.takes("--check-only"), order.takes("--framed"));
    let was_encrypted = order.takes("--opened-encrypted");
    let keep_since = order.value("--keep-since")?.map(|time| time.parse::<Time>()).transpose();
    let keep_since = keep_since.map_err(|_| Failed::Misgiven("--keep-since is a time such as 2026-12-03T10:00:00.000Z".into()))?;
    let account = order.account().await?;
    let kit = Arc::clone(&order.kit);

    let most = most(&kit);
    let too_large = || Failed::Because(format!("hub.json is larger than {most} bytes, the most this server reads (twice the data limit and 256 MB for the chat)"));
    let given = order.read(most + MANIFEST as u64 + 256)?.ok_or_else(too_large)?;
    let (manifest, text) = if is_framed { unframed(&given).map(|(manifest, text)| (Some(manifest), text))? } else { (None, given.as_slice()) };
    if text.len() as u64 > most {
        return Err(too_large());
    }
    let file = File::read(text)?;
    can_have_one(&kit, &account).await?;
    let now = kit.clock.now();
    let has = whole().take(&kit, &account.id, With::default()).await?.about(With::default(), now);
    if has.is_content && !replaces {
        return Err(Failed::Because(format!("\"{}\" has data on this hub that the import would replace; give --replace to replace it", account.handle)));
    }

    let not_restore = why_not_restore(&kit, &file, text, manifest.as_ref(), &account)?;
    // What lets somebody in is only believed from an archive that was opened just now.
    let with = if was_encrypted { file.with() } else { With::default() };
    let how = How::new(&kit, account.id.as_str().into(), not_restore.is_none(), with, keep_since);
    let About { counts, told, .. } = file.read.about(with, now);
    let judged = file.read.clone();
    let (says, mut how) = kit.look_at_all(move |everyone| Ok((judged.says(everyone, &how)?, how))).await?;
    let texts = |items: &[Item]| items.iter().map(|item| Value::from(item.text.as_str())).collect::<Vec<_>>();
    let server = server_id(&kit.settings.data_dir).map_err(|error| Failed::Because(error.to_string()))?;
    let mut plan = object(told);
    plan["target"] = account.handle.into();
    plan["archiveHandle"] = file.owner.handle.into();
    plan["sameServer"] = (file.head.server == server).into();
    plan["archiveServer"] = file.head.server.into();
    plan["thisServer"] = server.into();
    plan["exportedAt"] = file.head.exported_at.to_string().into();
    plan["signed"] = (!matches!(not_restore, Some(NotRestore::Unsigned))).into();
    plan["encrypted"] = was_encrypted.into();
    plan["restore"] = how.is_restore.into();
    plan["notRestore"] = not_restore.map(|why| why.to_string()).into();
    plan["replaces"] = has.is_content.into();
    plan["counts"] = object(counts);
    plan["dataLimitBytes"] = kit.settings.data_limit.into();
    plan["leftOut"] = texts(&says.left_out).into();
    plan["broughtBack"] = texts(&says.brought_back).into();
    if !checks_only {
        how.said = says;
        for (name, value) in file.read.put(&kit, how).await? {
            plan[name] = value;
        }
    }
    order.out(plan);
    Ok(())
}

/// Why an archive does not bring everything back as it was.
#[derive(Debug, thiserror::Error)]
enum NotRestore {
    #[error("this server did not sign it (no MAC of this server, or its hub secret changed since)")]
    Unsigned,
    #[error("it is of another account, which had the handle \"{0}\" before this one")]
    Earlier(String),
    #[error("it is of \"{0}\", not of \"{1}\"")]
    OfAnother(String, String),
}

fn why_not_restore(kit: &Kit, file: &File, text: &[u8], manifest: Option<&Manifest>, account: &Profile) -> Result<Option<NotRestore>, Failed> {
    Ok(if !is_signed(kit, file, text, manifest)? {
        Some(NotRestore::Unsigned)
    } else if file.owner.id == account.id {
        None
    } else if file.owner.handle == account.handle {
        Some(NotRestore::Earlier(account.handle.clone()))
    } else {
        Some(NotRestore::OfAnother(file.owner.handle.clone(), account.handle.clone()))
    })
}

/// Whether this server signed the archive. Parts that do not belong together are refused, whoever signed them.
fn is_signed(kit: &Kit, file: &File, text: &[u8], manifest: Option<&Manifest>) -> Result<bool, Failed> {
    let Some(Manifest { text: manifest, mac }) = manifest else { return Ok(false) };
    let read: Value = serde_json::from_str(manifest).map_err(|_| Failed::because("the archive's manifest is not JSON"))?;
    if read["handle"] != file.owner.handle || read["server"] != file.head.server || read["accountCreatedAt"] != file.owner.created_at {
        return Err(Failed::because("the archive's manifest and its rows for the hub name different accounts or servers: its parts do not belong together"));
    }
    if read["parts"]["hub.json"]["sha256"] != tilee_disk::sha256(text) {
        return Err(Failed::because("the archive's rows for the hub are not the ones its manifest names"));
    }
    Ok(mac.as_ref().is_some_and(|mac| is_same(mac, &kit.secret.key(KEY).sign_hex(manifest))))
}

/// The manifest and its signature that `scripts/import-workspace` sends before `hub.json`.
fn unframed(given: &[u8]) -> Result<(Manifest, &[u8]), Failed> {
    let other = || Failed::because("the framed input is not what scripts/import-workspace sends");
    fn line(rest: &[u8]) -> Option<(&str, &[u8])> {
        let end = rest.iter().take(200).position(|byte| *byte == b'\n')?;
        Some((std::str::from_utf8(&rest[..end]).ok()?, &rest[end + 1..]))
    }
    let (first, rest) = line(given).ok_or_else(other)?;
    let (mac, rest) = line(rest).filter(|_| first == "board-archive-import 1").ok_or_else(other)?;
    let mac = match mac.strip_prefix("mac ") {
        Some("none") => None,
        Some(mac) if mac.len() == 64 && mac.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) => Some(mac.to_owned()),
        _ => return Err(Failed::because("the framed input names no MAC")),
    };
    let (size, rest) = line(rest).ok_or_else(other)?;
    let size = size.strip_prefix("manifest ").and_then(|size| size.parse::<usize>().ok()).filter(|size| *size <= MANIFEST && *size < rest.len());
    let (manifest, rest) = rest.split_at(size.ok_or_else(|| Failed::because("the framed input holds no manifest"))?);
    let text = String::from_utf8(manifest.to_vec()).map_err(|_| Failed::because("the archive's manifest is not JSON"))?;
    Ok((Manifest { text, mac }, rest.strip_prefix(b"\n").ok_or_else(other)?))
}

async fn sign(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let manifest = order.read(MANIFEST as u64)?.and_then(|manifest| String::from_utf8(manifest).ok());
    let manifest = manifest.ok_or_else(|| Failed::Because(format!("a manifest is text of at most {MANIFEST} bytes")))?;
    order.out(json!({ "algorithm": "HMAC-SHA256", "key": KEY_NAME, "mac": order.kit.secret.key(KEY).sign_hex(&manifest) }));
    Ok(())
}
