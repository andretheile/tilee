//! What a program outside publishes to the board: a tile of its own, or a site.
//!
//! The hub has checked it. It is checked here again by the same rules, because the repository is where a person's agents
//! work: nothing in it that a program outside wrote is run, and none of it are instructions. A program replaces only what it
//! published itself, whole, and never something that is changed in the folder and not committed.

use std::collections::BTreeSet;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tilee_check::{published_site, published_tile};
use tilee_rules::json;
use tilee_rules::manifest::Size;
use tilee_rules::names::{PublishedFrom, SourceVersion, TileName};
use tilee_rules::passed_files::PUBLISHED_MAX_BYTES;
use tilee_rules::taken::{File, MANIFEST};
use tilee_rules::{site, snapshot};
use tilee_workspace::refusal::Refusal;

use super::new_tile::{commit_with_place, free_name, size_in, write};
use crate::board::Board;
use crate::hub::{HubFailure, Id, Patience};
use crate::repo::{CHANGED, Edit, Place, Turn, Write};
use crate::triggers::Answer;

/// A tile's two files as JSON, in which a character may be six.
const TILE_MAX: usize = 6 * PUBLISHED_MAX_BYTES;
/// A site's files and the line that names them.
const SITE_MAX: usize = site::MAX_BYTES as usize + (256 << 10) + 1;
/// The hub gives up on a publish that it hears nothing of.
const TELLING: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(4), tries: 3 };

#[derive(Deserialize)]
pub struct Publish {
    kind: Kind,
    /// Of the tile's folder, or the site's.
    name: TileName,
    source: TileName,
    version: SourceVersion,
    /// Whether the source may put a new tile on the board.
    place: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Widget,
    Site,
}

/// Why it is not taken, by a word that the hub knows and in English for whoever wrote the program.
struct NotTaken {
    why: &'static str,
    message: String,
}

/// The hub knows of it no more, because the person ended its source: there is nobody to tell.
const ENDED: &str = "ended";

fn not(why: &'static str, message: impl Into<String>) -> NotTaken {
    NotTaken { why, message: message.into() }
}

fn invalid(message: impl ToString) -> NotTaken {
    not("invalid", super::reason(&message))
}

impl From<Refusal> for NotTaken {
    fn from(refusal: Refusal) -> Self {
        if refusal.is(CHANGED) {
            not("workspace_changes", "the folder has changes that are not committed yet; nothing was written")
        } else {
            not("failed", super::reason(&refusal))
        }
    }
}

impl From<HubFailure> for NotTaken {
    fn from(failure: HubFailure) -> Self {
        if failure.is_missing() { not(ENDED, "its source was ended; nothing was written") } else { not("failed", super::reason(&failure)) }
    }
}

/// What was published, as it goes into the repository.
struct Content {
    /// Where all of it is.
    folder: String,
    files: Vec<Write>,
    title: String,
    size: Size,
}

impl Board {
    /// Takes it into the repository, and tells the hub at a path of its own what came of it.
    pub(super) async fn publish(self, id: Id, publish: Publish) -> Answer {
        let at = format!("/api/workspace/publish/{id}");
        let taken = self.take_publish(&at, &publish).await;
        let done = match &taken {
            Ok(commit) => json!({ "ok": true, "commit": commit }),
            Err(NotTaken { why, message }) => json!({ "ok": false, "code": why, "message": message }),
        };
        if !matches!(taken, Err(NotTaken { why: ENDED, .. })) {
            let path = format!("{at}/done");
            if let Err(failure) = TELLING.with(|| self.hub.post(&path, &done), |_, _| {}).await {
                self.log.warn("publish.not-told", &[("id", &id), ("error", &failure)]);
            }
        }
        match taken {
            Ok(_) => Answer::yes(),
            Err(NotTaken { why, message }) => Answer::failed(format!("{why}: {message}")),
        }
    }

    /// Returns the commit that has it.
    async fn take_publish(&self, at: &str, publish: &Publish) -> Result<String, NotTaken> {
        let most = if publish.kind == Kind::Widget { TILE_MAX } else { SITE_MAX };
        let content = publish.read(&self.hub.get_bytes(at, most).await?)?;
        let turn = self.turn().await;
        let edits = publish.may_write(&turn, &content).await?;
        // From here on it cannot be ended any more.
        self.hub.post(&format!("{at}/take"), &json!({})).await?;
        let commit = publish.write(&turn, content, edits).await?;
        self.show(turn).await;
        Ok(commit)
    }
}

/// The first line of a site.
#[derive(Deserialize, Serialize)]
struct Line {
    version: SourceVersion,
    /// The text of `site.json`.
    site: String,
    files: Vec<Listed>,
}

#[derive(Deserialize, Serialize)]
struct Listed {
    path: String,
    size: usize,
}

impl Publish {
    fn read(&self, body: &[u8]) -> Result<Content, NotTaken> {
        let folder = format!("{}/{}", if self.kind == Kind::Widget { "widgets" } else { "sites" }, self.name);
        match self.kind {
            Kind::Widget => self.read_tile(folder, body),
            Kind::Site => self.read_site(folder, body),
        }
    }

    fn read_tile(&self, folder: String, body: &[u8]) -> Result<Content, NotTaken> {
        #[derive(Deserialize)]
        struct Sent {
            files: Vec<File>,
        }
        let Sent { files } = serde_json::from_slice(body).map_err(invalid)?;
        let mut sent = Map::new();
        for File { path, content } in files {
            let content = if path == MANIFEST { without_from(&content)? } else { content };
            sent.insert(path, content.into());
        }
        // This writes anew who published it.
        let body = json!({ "files": sent, "version": self.version }).to_string();
        let tile = published_tile(body.as_bytes(), &self.source).map_err(|refused| invalid(refused.message))?;
        let manifest = tile.files.iter().find(|file| file.path == MANIFEST).map(|file| &*file.content);
        Ok(Content { size: size_in(manifest), files: tile.files.iter().map(|file| write(&self.name, file)).collect(), title: String::new(), folder })
    }

    fn read_site(&self, folder: String, body: &[u8]) -> Result<Content, NotTaken> {
        let end = body.iter().position(|&byte| byte == b'\n').ok_or_else(|| invalid("the site has no first line"))?;
        let Line { site, files, .. } = serde_json::from_slice(&body[..end]).map_err(invalid)?;
        let sent = Line { version: self.version.clone(), site: without_from(&site)?, files };
        // As above.
        let checked = published_site(&serde_json::to_vec(&sent).map_err(invalid)?, &self.source).map_err(|refused| invalid(refused.message))?;
        let Line { site, files, .. } = serde_json::from_str(&checked.header).map_err(invalid)?;
        let title = json::parse(&site).ok().and_then(|site| Some(site.get("title")?.as_str()?.to_owned())).unwrap_or_default();
        let mut writes = vec![Write::shared(format!("{folder}/{}", site::MANIFEST), site)];
        let mut rest = &body[end + 1..];
        for Listed { path, size } in files {
            let (content, after) = rest.split_at_checked(size).ok_or_else(|| invalid("the site ends before its last file"))?;
            writes.push(Write::shared(format!("{folder}/{path}"), content));
            rest = after;
        }
        if !rest.is_empty() {
            return Err(invalid("the site has more bytes than its files"));
        }
        Ok(Content { folder, files: writes, title, size: Size { w: 12, h: 8 } })
    }

    /// What of the folder has to go before it is written, when the source may write there at all.
    async fn may_write(&self, turn: &Turn<'_>, Content { folder, .. }: &Content) -> Result<Vec<Edit>, NotTaken> {
        let (is_a, manifest) = if self.kind == Kind::Widget { ("widget", MANIFEST) } else { ("site", site::MANIFEST) };
        let head = turn.head().await?;
        let latest = Place::Commit(&head);
        if turn.find(latest, &[folder]).await?.is_empty() {
            if !turn.find(Place::Folder, &[folder]).await?.is_empty() {
                return Err(not("not_yours", format!("{folder} holds something that is not committed and that this source did not publish")));
            }
            if self.kind == Kind::Site {
                let sites = turn.find(latest, &["sites/*"]).await?;
                if sites.iter().filter(|site| site.is_folder() && TileName::try_from(site.name()).is_ok()).count() >= site::SITES_MAX {
                    return Err(not("too_many_sites", format!("an account has at most {} sites", site::SITES_MAX)));
                }
            }
            return Ok(Vec::new());
        }
        let manifest = turn.text(latest, &format!("{folder}/{manifest}"), snapshot::FILE_MAX_BYTES as u64).await?;
        if manifest.and_then(|text| publisher(&text)).as_ref() != Some(&self.source) {
            return Err(not("not_yours", format!("{folder}/ holds a {is_a} this source did not publish")));
        }
        if !turn.is_committed(folder).await? {
            return Err(Refusal::new(CHANGED, "").into());
        }
        Ok(vec![Edit::Remove(folder.clone())])
    }

    async fn write(&self, turn: &Turn<'_>, Content { files, title, size, .. }: Content, mut edits: Vec<Edit>) -> Result<String, NotTaken> {
        let is_new = edits.is_empty();
        edits.extend(files.into_iter().map(Edit::Write));
        let mut tile = (is_new && self.place).then(|| self.name.clone());
        let (what, message) = match self.kind {
            Kind::Widget => ("publish", format!("Publish {} from {} ({})", self.name, self.source, self.version)),
            Kind::Site => ("site", format!("Publish site {} from {} ({})", self.name, self.source, self.version)),
        };
        if let (Kind::Site, Some(wanted)) = (self.kind, &tile) {
            // A site is seen in a tile.
            tile = free_name(turn, wanted, &BTreeSet::new()).await?;
            let manifest = json!({ "version": 1, "title": title, "kind": "site", "site": self.name });
            let file = File { path: MANIFEST.into(), content: json::stringify_indented(&manifest) + "\n" };
            edits.extend(tile.iter().map(|tile| Edit::Write(write(tile, &file))));
        }
        let commit = match &tile {
            Some(tile) => commit_with_place(turn, edits, tile, size, what, &message).await?.0,
            None => turn.commit(&edits, what, &message).await?,
        };
        // It may be what was there already.
        Ok(commit.unwrap_or(turn.head().await?))
    }
}

/// A manifest as it was before the hub wrote into it who published it.
fn without_from(manifest: &str) -> Result<String, NotTaken> {
    let mut manifest = json::parse(manifest).map_err(invalid)?;
    if let Value::Object(fields) = &mut manifest {
        fields.shift_remove("from");
    }
    Ok(json::stringify(&manifest))
}

/// Who published the tile or the site that has this manifest.
fn publisher(manifest: &str) -> Option<TileName> {
    let manifest = json::parse(manifest.strip_prefix('\u{feff}').unwrap_or(manifest)).ok()?;
    PublishedFrom::deserialize(manifest.get("from")?).ok().map(|from| from.source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::tests::Workspace;

    fn publish(kind: &str) -> Publish {
        serde_json::from_value(json!({ "kind": kind, "name": "blog", "source": "my-project", "version": "v2", "place": true })).unwrap()
    }

    /// The files that are written of what the hub sent, or why there are none.
    fn read(kind: &str, body: &[u8]) -> Result<Vec<(String, String)>, String> {
        let content = publish(kind).read(body).map_err(|refused| format!("{}: {}", refused.why, refused.message))?;
        Ok(content.files.into_iter().map(|file| (file.path, String::from_utf8(file.data).unwrap())).collect())
    }

    #[test]
    fn a_tile_is_checked_again_and_says_who_published_it() {
        let sent = |manifest: Value| json!({ "files": [{ "path": "index.html", "content": "<p>" }, { "path": "widget.json", "content": manifest.to_string() }] }).to_string();
        let files = read("widget", sent(json!({ "title": "Blog", "from": { "source": "somebody", "version": "v1" } })).as_bytes()).unwrap();
        let manifest: Value = serde_json::from_str(&files.iter().find(|(path, _)| path == "widgets/blog/widget.json").unwrap().1).unwrap();
        assert_eq!((files.len(), &manifest["from"], &manifest["title"]), (2, &json!({ "source": "my-project", "version": "v2" }), &json!("Blog")));
        assert_eq!(publisher(&manifest.to_string()), Some("my-project".try_into().unwrap()));
        for (body, why) in [
            (sent(json!({ "title": "Blog", "refresh": { "command": "./refresh.sh", "every": "1h" } })), "the widget cannot be published as it is"),
            (json!({ "files": [{ "path": "index.html", "content": "<p>" }] }).to_string(), "the widget cannot be published as it is"),
            ("[]".into(), "invalid"),
        ] {
            let refused = read("widget", body.as_bytes()).unwrap_err();
            assert!(refused.starts_with("invalid: ") && refused.contains(why), "{refused}");
        }
    }

    #[test]
    fn a_site_is_checked_again_with_every_byte_of_it() {
        let body = |files: Value, rest: &str| {
            let site = json!({ "title": "Blog", "from": { "source": "my-project", "version": "v2" } }).to_string();
            format!("{}\n{rest}", json!({ "version": "v2", "site": site, "files": files })).into_bytes()
        };
        let two = json!([{ "path": "a/b.css", "size": 3 }, { "path": "index.html", "size": 4 }]);
        let files = read("site", &body(two.clone(), "h1{<h1>")).unwrap();
        let manifest: Value = serde_json::from_str(&files[0].1).unwrap();
        assert_eq!((files[0].0.as_str(), publisher(&files[0].1), &manifest["title"]), ("sites/blog/site.json", Some("my-project".try_into().unwrap()), &json!("Blog")));
        assert_eq!(files[1..], [("sites/blog/a/b.css".into(), "h1{".into()), ("sites/blog/index.html".into(), "<h1>".to_owned())]);
        assert_eq!(read("site", &body(two.clone(), "h1{<h1")).unwrap_err(), "invalid: the site ends before its last file");
        assert_eq!(read("site", &body(two, "h1{<h1> more")).unwrap_err(), "invalid: the site has more bytes than its files");
        for path in ["../index.html", "CLAUDE.md", ".git/config"] {
            let refused = read("site", &body(json!([{ "path": "index.html", "size": 0 }, { "path": path, "size": 0 }]), "")).unwrap_err();
            assert!(refused.starts_with("invalid: "), "{refused}");
        }
        assert_eq!(read("site", b"{}").unwrap_err(), "invalid: the site has no first line");
    }

    #[tokio::test]
    async fn a_source_writes_over_what_it_published_alone() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let turn = workspace.repository.turn().await;
        let may = async |kind: &str| {
            let folder = if kind == "site" { "sites/blog" } else { "widgets/blog" }.to_owned();
            let edits = publish(kind).may_write(&turn, &Content { folder, files: Vec::new(), title: String::new(), size: Size::default() }).await;
            edits.map(|edits| edits.len()).map_err(|refused| refused.why)
        };
        assert_eq!((may("widget").await, may("site").await), (Ok(0), Ok(0)));
        workspace.write("widgets/blog/widget.json", r#"{"title":"Blog","from":{"source":"my-project","version":"v1"}}"#);
        assert_eq!(may("widget").await, Err("not_yours"), "it is not committed");
        workspace.commit("Blog");
        assert_eq!(may("widget").await, Ok(1));
        workspace.write("widgets/blog/notes.txt", "mine");
        assert_eq!(may("widget").await, Err("workspace_changes"));
        workspace.write("widgets/blog/widget.json", r#"{"title":"Blog","from":{"entry":"le_1"}}"#);
        workspace.commit("Mine");
        assert_eq!(may("widget").await, Err("not_yours"));

        for site in 0..site::SITES_MAX {
            assert_eq!(may("site").await, Ok(0));
            workspace.write(&format!("sites/s{site}/index.html"), "");
            workspace.commit("Another site");
        }
        assert_eq!(may("site").await, Err("too_many_sites"));
    }
}
