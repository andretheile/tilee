//! What was given and is kept: what is known of it in the table `given_files`, its bytes in the account's folder. A file
//! without a row is nothing, so it may stay for a while where something went wrong. A row without its file never is.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rusqlite::{OptionalExtension as _, Row, params};
use serde::{Deserialize, Serialize};
use tempfile::TempPath;
use tilee_boards::TileId;
use tilee_channels::GivenFile;
use tilee_disk::{account_folder, make_real_dirs};
use tilee_kit::archive::{About, Archive, Archived, How, With};
use tilee_kit::limits::Wait;
use tilee_kit::{Answer, Caller, Everyone, Kit, Refusal, Time};
use tilee_rules::names::{PictureKey, TileName};
use tilee_storage::Result;

use super::new_id;
use super::picture::Drawn;
use crate::aside;
use crate::others::revision_with;

/// So many pictures a tile has.
const PICTURES: i64 = 20;
/// A file of the chat is there for so long. Then the chat still says that there was one. So long are the pictures of a tile
/// kept that is gone, for when it is restored.
const STAYS: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const FOLDER: &str = "given";

pub struct Kept {
    kit: Arc<Kit>,
}

/// What a file is for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum For {
    /// The person, whom an assistant names it to in the chat.
    Chat,
    /// A tile, which has it under this key.
    Tile(TileName, PictureKey),
}

/// A file that is to be kept.
pub struct New {
    pub name: String,
    pub is_for: For,
    pub file: TempPath,
    pub bytes: u64,
    /// What is known of it if it is a picture, and anything to be saved otherwise.
    pub picture: Option<Drawn>,
}

/// A file as it is known.
#[derive(Clone, Debug, PartialEq)]
pub struct File {
    pub id: String,
    pub name: String,
    /// 0 when its time is over.
    pub bytes: u64,
    /// Whether it is a picture that is shown, or something to be saved.
    pub is_picture: bool,
    pub mime: String,
    /// The width and height of a picture that does not move.
    pub still: Option<(u32, u32)>,
    /// The tile that has it, and the key by which.
    pub tile: Option<(String, String)>,
    pub created_at: Time,
    /// When it goes by itself: a file of the chat, and a picture whose tile is gone.
    pub expires_at: Option<Time>,
    /// Its time is over. Only that it was there is still known.
    pub is_over: bool,
}

/// The pictures of a tile: the key of each, and the file that has it now.
pub type Pictures = BTreeMap<String, String>;

const COLUMNS: &str = "id, name, size, picture, type, widget, pic_key, created_at, expires_at, expired, width, height, frames";

impl For {
    /// As the table calls it.
    const fn kind(&self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Tile(..) => "widget",
        }
    }
}

impl New {
    /// What it is served as.
    pub fn mime(&self) -> &'static str {
        self.picture.as_ref().map_or("application/octet-stream", |picture| picture.mime)
    }
}

impl File {
    fn read(row: &Row<'_>, now: Time) -> rusqlite::Result<Self> {
        let expires_at = row.get::<_, Option<i64>>(8)?.map(Time);
        let is_over = row.get::<_, bool>(9)? || expires_at.is_some_and(|at| at <= now);
        let size = row.get::<_, Option<u32>>(10)?.zip(row.get(11)?);
        let moves = row.get::<_, Option<u32>>(12)?.is_some_and(|frames| frames > 1);
        Ok(Self {
            id: row.get(0)?,
            name: row.get(1)?,
            bytes: if is_over { 0 } else { row.get(2)? },
            is_picture: row.get(3)?,
            mime: row.get(4)?,
            still: size.filter(|_| !moves),
            tile: row.get::<_, Option<String>>(5)?.zip(row.get(6)?),
            created_at: Time(row.get(7)?),
            expires_at,
            is_over,
        })
    }

    /// One of an account.
    pub fn find(everyone: &Everyone<'_>, account: &str, id: &str) -> Result<Option<Self>> {
        let find = format!("SELECT {COLUMNS} FROM given_files WHERE id = ? AND user_id = ?");
        Ok(everyone.db().prepare_cached(&find)?.query_one([id, account], |row| Self::read(row, everyone.now())).optional()?)
    }

    /// Whether it was given in the chat and is there still.
    pub const fn is_in_chat(&self) -> bool {
        self.tile.is_none() && !self.is_over
    }
}

impl Kept {
    pub fn new(kit: &Arc<Kit>) -> Self {
        Self { kit: Arc::clone(kit) }
    }

    /// Where the bytes of a file are.
    pub fn path(&self, account: &str, id: &str) -> Answer<PathBuf> {
        let folder = account_folder(&self.kit.settings.data_dir, account).map_err(|_| Refusal::impossible("the id of an account names a folder"))?;
        Ok(folder.join(FOLDER).join(id))
    }

    /// How many bytes an account has here.
    pub async fn bytes(&self, account: Arc<str>) -> Answer<u64> {
        let look = self.kit.look_at_all(move |everyone| {
            let sum = "SELECT COALESCE(SUM(size), 0) FROM given_files WHERE user_id = ? AND expired = 0 AND (expires_at IS NULL OR expires_at > ?)";
            Ok(everyone.db().prepare_cached(sum)?.query_one(params![account, everyone.now().0], |row| row.get(0))?)
        });
        look.await
    }

    /// Counts what an account gives, by what it says before it comes. Whatever becomes of it, it held room on its way and
    /// so is not for nothing: 429 `day_full` when it is more than `most` bytes within a day.
    pub async fn counts(&self, account: &Arc<str>, bytes: u64, most: u64) -> Answer<()> {
        let account = Arc::clone(account);
        let change = self.kit.change_all(move |everyone| {
            let (db, now) = (everyone.db(), everyone.now());
            db.prepare_cached("DELETE FROM given_log WHERE at <= ?")?.execute([(now - DAY).0])?;
            let mut given = db.prepare_cached("SELECT at, bytes FROM given_log WHERE user_id = ? ORDER BY at")?;
            let given: Vec<(i64, u64)> = given.query_map([&account], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            let mut left = bytes + given.iter().map(|(_, bytes)| bytes).sum::<u64>();
            if left <= most {
                db.prepare_cached("INSERT INTO given_log (user_id, at, bytes) VALUES (?, ?, ?)")?.execute(params![account, now.0, bytes])?;
                return Ok(());
            }
            // There is room once enough of the oldest are a day ago.
            let opens = given.iter().find(|(_, bytes)| {
                left -= bytes;
                left <= most
            });
            let wait = opens.map_or(DAY, |(at, _)| Duration::from_millis(u64::try_from((Time(*at) + DAY).0 - now.0).unwrap_or_default()));
            let says = format!("an account gives at most {} of files a day; try again later (Retry-After)", megabytes(most));
            Err(Refusal::new(axum::http::StatusCode::TOO_MANY_REQUESTS, "day_full", says).retry_after(Wait(wait)))
        });
        change.await
    }

    /// How many bytes a new file gives back, as it comes in the place of another: 400 `too_many_pictures` when the tile has
    /// no place for one more.
    pub async fn replaces(&self, account: &Arc<str>, is_for: &For) -> Answer<u64> {
        let (account, is_for) = (Arc::clone(account), is_for.clone());
        self.kit.look_at_all(move |everyone| Ok(replaced(everyone, &account, &is_for)?.map_or(0, |(_, bytes)| bytes))).await
    }

    /// Keeps a file for the caller's account, if they may still give one. `then` is done once it is kept.
    pub async fn keep(&self, caller: &Caller, new: New, then: impl FnOnce() + Send + 'static) -> Answer<String> {
        let id = new_id();
        let (caller, data) = (caller.clone(), self.kit.settings.data_dir.clone());
        let to = self.path(&caller.account, &id)?;
        let change = self.kit.change_all(move |everyone| {
            caller.still(everyone)?;
            let (account, now) = (&caller.account, everyone.now());
            let mime = new.mime();
            let New { name, is_for, file, bytes, picture } = new;
            let old = replaced(everyone, account, &is_for)?.map(|(id, _)| id);
            if let Some(old) = &old {
                everyone.db().prepare_cached("DELETE FROM given_files WHERE id = ?")?.execute([old])?;
            }
            let (tile, key) = if let For::Tile(tile, key) = &is_for { (Some(&**tile), Some(&**key)) } else { (None, None) };
            let expires_at = (is_for == For::Chat).then(|| (now + STAYS).0);
            let [width, height, frames] = [|picture: &Drawn| picture.width, |picture: &Drawn| picture.height, |picture: &Drawn| picture.frames].map(|of| picture.as_ref().map(of));
            let mut insert = everyone.db().prepare_cached(
                "INSERT INTO given_files (id, user_id, kind, name, size, picture, type, width, height, frames, widget, pic_key, created_at, expires_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )?;
            insert.execute(params![id, account, is_for.kind(), name, bytes, picture.is_some(), mime, width, height, frames, tile, key, now.0, expires_at])?;
            // One rename, in the step that says that it is there.
            let folder = to.parent().unwrap_or(&to);
            make_real_dirs(&data, folder).map_err(|error| Refusal::broken(std::io::Error::other(format!("{error:#}"))))?;
            file.persist(&to).map_err(|error| Refusal::broken(error.error))?;
            everyone.after(move || {
                if let Some(old) = old {
                    _ = tilee_disk::remove(&to.with_file_name(old));
                }
                then();
            });
            Ok(id)
        });
        change.await
    }

    /// Every file of an account, the newest first.
    pub async fn all(&self, account: &Arc<str>) -> Answer<Vec<File>> {
        let account = Arc::clone(account);
        let look = self.kit.look_at_all(move |everyone| {
            let all = format!("SELECT {COLUMNS} FROM given_files WHERE user_id = ? ORDER BY created_at DESC, id");
            Ok(everyone.db().prepare_cached(&all)?.query_map([account], |row| File::read(row, everyone.now()))?.collect::<rusqlite::Result<_>>()?)
        });
        look.await
    }

    pub async fn find(&self, account: &Arc<str>, id: &str) -> Answer<Option<File>> {
        let (account, id) = (Arc::clone(account), id.to_owned());
        self.kit.look_at_all(move |everyone| Ok(File::find(everyone, &account, &id)?)).await
    }

    /// A file of the chat with what is in it, if it is there still.
    pub async fn read(&self, account: &Arc<str>, id: &str) -> Answer<Option<GivenFile>> {
        let Some(file) = self.find(account, id).await?.filter(File::is_in_chat) else { return Ok(None) };
        match tokio::fs::read(self.path(account, id)?).await {
            Ok(bytes) => Ok(Some(GivenFile { name: file.name, kind: file.mime, bytes: bytes.into(), still: file.still })),
            // It was removed just now.
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// Removes a file of the caller's account. False when it is gone already.
    pub async fn remove(&self, caller: &Caller, id: &str, then: impl FnOnce() + Send + 'static) -> Answer<bool> {
        let (caller, id, path) = (caller.clone(), id.to_owned(), self.path(&caller.account, id)?);
        let change = self.kit.change_all(move |everyone| {
            caller.still(everyone)?;
            let gone = everyone.db().prepare_cached("DELETE FROM given_files WHERE id = ? AND user_id = ?")?.execute(params![id, caller.account])? > 0;
            if gone {
                everyone.after(move || {
                    _ = tilee_disk::remove(&path);
                    then();
                });
            }
            Ok(gone)
        });
        change.await
    }

    /// The pictures of a tile.
    pub async fn pictures(&self, tile: TileId) -> Answer<Pictures> {
        self.kit.look_at_all(move |everyone| pictures_of(everyone, &tile)).await
    }

    /// The revisions of tiles, in the same order, with the pictures that each has now: another picture is another revision,
    /// so that whoever shows the tile loads it again.
    pub async fn revisions(&self, tiles: Vec<(TileId, String)>) -> Answer<Vec<String>> {
        let look = self.kit.look_at_all(move |everyone| {
            let revision = |(tile, revision): (TileId, String)| {
                let pictures = pictures_of(everyone, &tile)?;
                if pictures.is_empty() {
                    return Ok(revision);
                }
                let version: Vec<_> = pictures.iter().map(|(key, id)| format!("{key}={id}")).collect();
                Ok(revision_with(&revision, &format!("pictures {}", version.join(","))))
            };
            tiles.into_iter().map(revision).collect()
        });
        look.await
    }

    /// Has the time of the pictures begin whose tile an account has no more, and end where the tile is back. It is done
    /// before anything that is asked from now on. `then` is done if there were some.
    pub fn follow(&self, account: &Arc<str>, has: impl Fn(&str) -> bool + Send + 'static, then: impl FnOnce() + Send + 'static) {
        let account = Arc::clone(account);
        let change = self.kit.change_all(move |everyone| {
            let mut all = everyone.db().prepare_cached("SELECT id, widget, expires_at IS NOT NULL FROM given_files WHERE user_id = ? AND kind = 'widget'")?;
            let all = all.query_map([&account], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?.collect::<rusqlite::Result<Vec<(String, String, bool)>>>()?;
            let other: Vec<_> = all.into_iter().filter(|(_, tile, goes)| has(tile) == *goes).collect();
            let mut set = everyone.db().prepare_cached("UPDATE given_files SET expires_at = ? WHERE id = ?")?;
            for (id, _, goes) in &other {
                set.execute(params![(!goes).then(|| (everyone.now() + STAYS).0), id])?;
            }
            if !other.is_empty() {
                everyone.after(then);
            }
            Ok(())
        });
        let log = self.kit.log.clone();
        self.kit.work.begin(async move {
            if let Err(error) = change.await {
                log.warn("given.not-followed", &[("error", &error)]);
            }
        });
    }

    /// Removes the bytes of the files whose time is over. Of a picture nothing is left, and its tile gets none back.
    pub(crate) async fn clear_away(&self) -> Answer<()> {
        let pictures = self.kit.change_all(|everyone| {
            let mut gone = everyone.db().prepare_cached("DELETE FROM given_files WHERE kind = 'widget' AND expires_at <= ? RETURNING user_id, id")?;
            Ok(gone.query_map([everyone.now().0], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<(String, String)>>>()?)
        });
        self.remove_bytes(&pictures.await?).await?;
        let over = self.kit.look_at_all(|everyone| {
            let mut over =
                everyone.db().prepare_cached("SELECT user_id, id FROM given_files WHERE kind = 'chat' AND expired = 0 AND expires_at IS NOT NULL AND expires_at <= ?")?;
            Ok(over.query_map([everyone.now().0], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<(String, String)>>>()?)
        });
        let over = over.await?;
        if over.is_empty() {
            return Ok(());
        }
        self.remove_bytes(&over).await?;
        let change = self.kit.change_all(move |everyone| {
            let mut clear = everyone.db().prepare_cached("UPDATE given_files SET expired = 1, size = 0 WHERE id = ?")?;
            over.iter().try_for_each(|(_, id)| Ok(clear.execute([id]).map(drop)?))
        });
        change.await
    }

    /// Of files, each with its account.
    async fn remove_bytes(&self, of: &[(String, String)]) -> Answer<()> {
        let paths = of.iter().map(|(account, id)| self.path(account, id)).collect::<Answer<Vec<_>>>()?;
        aside(move || Ok(paths.iter().try_for_each(|path| tilee_disk::remove(path))?)).await
    }

    /// Removes the files that no row knows, as the hub may have been stopped between the one and the other. For the start,
    /// before anything new comes.
    pub(crate) async fn remove_unknown(&self) -> Answer<()> {
        let users = self.kit.settings.data_dir.join("users");
        let found = aside(move || {
            let mut found = Vec::new();
            for account in tilee_disk::names(&users)? {
                let names = tilee_disk::names(&users.join(&account).join(FOLDER));
                found.extend(names.unwrap_or_default().into_iter().map(|id| (account.clone(), id)));
            }
            Ok(found)
        });
        let found = found.await?;
        // In its turn among the changes, so that none that is just being kept is taken for one that nobody knows.
        let look = self.kit.change_all(move |everyone| {
            let mut known = everyone.db().prepare_cached("SELECT 1 FROM given_files WHERE id = ? AND user_id = ?")?;
            let mut unknown = Vec::new();
            for (account, id) in found {
                if !known.exists([&id, &account])? {
                    unknown.push((account, id));
                }
            }
            Ok(unknown)
        });
        let users = self.kit.settings.data_dir.join("users");
        let unknown = look.await?;
        aside(move || Ok(unknown.iter().try_for_each(|(account, id)| tilee_disk::remove(&users.join(account).join(FOLDER).join(id)))?)).await
    }
}

/// The file that one of the same tile and key takes the place of, and its bytes.
fn replaced(everyone: &Everyone<'_>, account: &str, is_for: &For) -> Answer<Option<(String, u64)>> {
    let For::Tile(tile, key) = is_for else { return Ok(None) };
    let mut find = everyone.db().prepare_cached("SELECT id, size FROM given_files WHERE user_id = ? AND kind = 'widget' AND widget = ? AND pic_key = ?")?;
    let old = find.query_one([account, tile, key], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
    if old.is_none() {
        let mut count = everyone.db().prepare_cached("SELECT COUNT(*) FROM given_files WHERE user_id = ? AND kind = 'widget' AND widget = ?")?;
        if count.query_one([account, tile], |row| row.get::<_, i64>(0))? >= PICTURES {
            let says = format!("widget \"{tile}\" keeps {PICTURES} pictures already (the most); replace one under its key with --as <key>");
            return Err(Refusal::invalid("too_many_pictures", says));
        }
    }
    Ok(old)
}

fn pictures_of(everyone: &Everyone<'_>, tile: &TileId) -> Answer<Pictures> {
    let mut all = everyone.db().prepare_cached("SELECT pic_key, id FROM given_files WHERE user_id = ? AND kind = 'widget' AND widget = ?")?;
    Ok(all.query_map([&*tile.owner, &*tile.name], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?)
}

/// How much something is, for people: "20 MB", "0.6 MB".
pub fn megabytes(bytes: u64) -> String {
    let mb = bytes as f64 / (1024.0 * 1024.0);
    if mb >= 10.0 { format!("{} MB", mb.round()) } else { format!("{mb:.1} MB") }
}

/// What an account's archive says of the files that were given: they are in none, and stay on their server.
#[must_use]
pub fn archive() -> Archive {
    Archive::new().with::<Stay>()
}

#[derive(Default, Serialize, Deserialize)]
struct Stay {
    #[serde(skip)]
    files: u64,
    #[serde(skip)]
    is_content: bool,
}

impl Archived for Stay {
    const FIELDS: &'static [&'static str] = &[];

    fn take_between(&mut self, everyone: &Everyone<'_>, account: &str, _: With) -> Answer<()> {
        let count = "SELECT COUNT(*) FILTER (WHERE expired = 0), COUNT(*) > 0 FROM given_files WHERE user_id = ?";
        (self.files, self.is_content) = everyone.db().query_one(count, [account], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(())
    }

    fn about(&self, _: With, _: Time) -> About {
        About { stays: vec![("givenFiles", self.files)], is_content: self.is_content, ..About::default() }
    }

    /// With the board of another workspace nothing stays of what the one before gave. What the new one gave meanwhile does.
    fn put_between(&self, everyone: &Everyone<'_>, how: &How) -> Answer<()> {
        if how.is_restore {
            return Ok(());
        }
        let since = how.keep_since.map_or(i64::MAX, |since| since.0);
        let mut gone = everyone.db().prepare("DELETE FROM given_files WHERE user_id = ? AND created_at < ? RETURNING id")?;
        for id in gone.query_map(params![how.account, since], |row| row.get::<_, String>(0))? {
            how.removes(format!("{FOLDER}/{}", id?));
        }
        Ok(())
    }
}
