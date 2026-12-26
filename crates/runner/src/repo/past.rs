//! What became of each tile's folder: the commits that changed it, back through its renames.
//!
//! All of it comes from one walk through the commits. A commit removed a tile when the folder is gone after it, and renamed
//! one when git finds the folder's files again in a new one: the new one's past goes on with the older one's, which was
//! not removed then. What a commit did never changes, so a commit on top of those that were walked is only added to them.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use tilee_clock::Time;
use tilee_rules::json::{self, whole};
use tilee_rules::names::TileName;
use tilee_rules::text::{first_units, trim};
use tilee_workspace::refusal::Result;

use super::Repository;
use super::place::in_lots;

/// So many commits are added to those that were walked. After more, all are walked again.
const ADDED: usize = 1000;
const SUBJECT_MAX: usize = 500;
const AUTHOR_MAX: usize = 200;
const TITLE_MAX: usize = 200;
/// The last second of the year 9999. A commit may say any number, and a later one is no time.
const LAST_SECOND: u64 = 253_402_300_799;
/// A larger `widget.json` is none.
const MANIFEST_MAX: u64 = 256 * 1024;

/// How `git log` says what each commit did: its fields between two marks that no text has, and then each path.
const LOG: [&str; 11] = [
    "log",
    "-z",
    "--format=%x01%H%x1f%P%x1f%at%x1f%an%x1f%s",
    "--name-status",
    "--find-renames",
    "--root",
    "--no-follow",
    "--no-color",
    "--no-relative",
    "--no-notes",
    "--no-decorate",
];

#[derive(Clone, Debug)]
pub struct Commit {
    pub sha: String,
    /// The first line of its message.
    pub message: String,
    pub at: Time,
    pub author: String,
}

/// The commits up to one of them, as far as they changed a tile's folder.
pub struct Past {
    head: String,
    /// The newest first.
    commits: Vec<Arc<Walked>>,
    /// Where in the list each folder was changed.
    changes: HashMap<TileName, Vec<usize>>,
}

struct Walked {
    commit: Commit,
    /// The folders that it changed.
    tiles: BTreeMap<TileName, Change>,
}

#[derive(Default)]
struct Change {
    /// The folder is gone after it.
    is_gone: bool,
    /// The name that the folder had before it.
    was: Option<TileName>,
    /// It has another name since.
    is_renamed: bool,
    /// What the folder's `widget.json` says after it, or said before when the folder is gone.
    told: Told,
}

/// What a `widget.json` says that need not be right otherwise.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Told {
    pub title: Option<String>,
    /// The form of the contents that the tile reads.
    pub data_version: Option<i64>,
}

/// A tile as one commit left it.
pub struct Version<'a> {
    pub commit: &'a Commit,
    /// The folder's name then.
    pub name: &'a TileName,
    /// There is no version of it: the commit removed it.
    pub is_gone: bool,
    pub told: &'a Told,
}

impl Told {
    fn read(manifest: &[u8]) -> Self {
        let Some(serde_json::Value::Object(manifest)) = std::str::from_utf8(manifest).ok().and_then(|text| json::parse(text).ok()) else { return Self::default() };
        let title = manifest.get("title").and_then(|title| title.as_str()).map(trim).filter(|title| !title.is_empty());
        let data_version = manifest.get("dataVersion").map_or(Some(1), whole).filter(|version| *version >= 1);
        Self { title: title.map(|title| first_units(title, TITLE_MAX).to_owned()), data_version }
    }
}

impl Past {
    fn of(head: &str, commits: Vec<Arc<Walked>>) -> Self {
        let mut changes = HashMap::<_, Vec<_>>::new();
        for (at, walked) in commits.iter().enumerate() {
            for tile in walked.tiles.keys() {
                changes.entry(tile.clone()).or_default().push(at);
            }
        }
        Self { head: head.to_owned(), commits, changes }
    }

    /// The versions of a tile, the newest first, those from before it had its name too.
    pub fn versions(&self, tile: &TileName) -> impl Iterator<Item = Version<'_>> {
        let mut next = self.change(tile, 0);
        std::iter::from_fn(move || {
            let (at, name) = next.take()?;
            let walked = &self.commits[at];
            let change = &walked.tiles[name];
            next = self.change(change.was.as_ref().unwrap_or(name), at + 1);
            Some(Version { commit: &walked.commit, name, is_gone: change.is_gone, told: &change.told })
        })
    }

    /// Every tile as every commit left it that changed it, the oldest first.
    pub fn all(&self) -> impl Iterator<Item = (&str, &TileName)> {
        self.commits.iter().rev().flat_map(move |walked| walked.tiles.iter().filter(|(_, change)| !change.is_gone).map(|(tile, _)| (walked.commit.sha.as_str(), tile)))
    }

    /// The first change of a folder from there on.
    fn change(&self, tile: &TileName, from: usize) -> Option<(usize, &TileName)> {
        let (name, changes) = self.changes.get_key_value(tile)?;
        let at = changes[changes.partition_point(|&at| at < from)..].first()?;
        Some((*at, name))
    }

    /// The tiles whose last change was that they were removed, the latest first, each with the commit that did.
    pub fn removed(&self) -> impl Iterator<Item = (&TileName, Version<'_>)> {
        let mut last: Vec<_> = self.changes.iter().filter_map(|(tile, changes)| Some((*changes.first()?, tile))).collect();
        last.sort_unstable();
        last.into_iter().filter_map(|(at, tile)| {
            let change = &self.commits[at].tiles[tile];
            (change.is_gone && !change.is_renamed).then(|| (tile, Version { commit: &self.commits[at].commit, name: tile, is_gone: true, told: &change.told }))
        })
    }

    /// The tiles that each commit changed, by its name.
    pub fn changed(&self) -> HashMap<&str, Vec<&TileName>> {
        self.commits.iter().map(|walked| (walked.commit.sha.as_str(), walked.tiles.keys().collect())).collect()
    }
}

/// What a commit did, as `git log` says it.
struct Said {
    commit: Commit,
    parents: Vec<String>,
    touched: BTreeSet<TileName>,
    /// Folders that a file was taken out of: they may be gone.
    emptied: BTreeSet<TileName>,
    /// How many files a folder got from each other one.
    moved: BTreeMap<TileName, BTreeMap<TileName, usize>>,
}

/// The tile whose file this is.
fn tile_of(path: &str) -> Option<TileName> {
    let (tile, _) = path.strip_prefix("widgets/")?.split_once('/')?;
    tile.try_into().ok()
}

fn read_commit(fields: &str) -> Option<(Commit, Vec<String>)> {
    let [sha, parents, at, author, message] = <[&str; 5]>::try_from(fields.splitn(5, '\x1f').collect::<Vec<_>>()).ok()?;
    let at = SystemTime::UNIX_EPOCH + Duration::from_secs(at.parse().unwrap_or_default()).min(Duration::from_secs(LAST_SECOND));
    let commit = Commit { sha: sha.to_owned(), message: first_units(message, SUBJECT_MAX).to_owned(), at: at.into(), author: first_units(author, AUTHOR_MAX).to_owned() };
    Some((commit, parents.split(' ').filter(|parent| !parent.is_empty()).map(str::to_owned).collect()))
}

fn read_log(out: &str) -> Vec<Said> {
    let mut commits: Vec<Said> = Vec::new();
    let mut parts = out.split('\0').map(|part| part.strip_prefix('\n').unwrap_or(part));
    while let Some(part) = parts.next() {
        if let Some(fields) = part.strip_prefix('\x01') {
            commits.extend(read_commit(fields).map(|(commit, parents)| Said { commit, parents, touched: BTreeSet::new(), emptied: BTreeSet::new(), moved: BTreeMap::new() }));
            continue;
        }
        let (Some(what), Some(commit)) = (part.bytes().next(), commits.last_mut()) else { continue };
        let mut tile = || parts.next().and_then(tile_of);
        match what {
            b'R' | b'C' => {
                let (from, to) = (tile(), tile());
                commit.touched.extend(to.clone());
                // A copy leaves what it is of as it was.
                if let Some(from) = from.filter(|_| what == b'R') {
                    commit.touched.insert(from.clone());
                    commit.emptied.insert(from.clone());
                    if let Some(to) = to.filter(|to| *to != from) {
                        *commit.moved.entry(to).or_default().entry(from).or_default() += 1;
                    }
                }
            }
            _ => {
                let Some(tile) = tile() else { continue };
                if what == b'D' {
                    commit.emptied.insert(tile.clone());
                }
                commit.touched.insert(tile);
            }
        }
    }
    commits
}

/// Whether each of these commits, the newest first, has nothing but the one before it under it.
fn is_line(from: &str, commits: &[Said], to: &str) -> bool {
    let before = commits.iter().skip(1).map(|said| said.commit.sha.as_str()).chain([from]);
    commits.first().is_some_and(|newest| newest.commit.sha == to) && commits.iter().zip(before).all(|(said, before)| said.parents == [before])
}

impl Repository {
    /// The latest commits up to one, the newest first.
    pub async fn commits(&self, head: &str, most: usize) -> Result<Vec<Commit>> {
        let [log, z, format, ..] = LOG;
        let out = self.git.says(&[log, z, format, &format!("--max-count={most}"), head, "--"]).await?;
        Ok(out.split('\0').filter_map(|part| Some(read_commit(part.strip_prefix('\x01')?)?.0)).collect())
    }

    /// What became of each tile up to a commit.
    pub async fn past(&self, head: &str) -> Result<Arc<Past>> {
        let mut known = self.past.lock().await;
        if let Some(past) = known.as_ref().filter(|past| past.head == head) {
            return Ok(Arc::clone(past));
        }
        let commits = match known.as_ref() {
            Some(past) => match self.walk_on(past, head).await? {
                Some(commits) => commits,
                None => self.walk(head).await?,
            },
            None => self.walk(head).await?,
        };
        let past = Arc::new(Past::of(head, commits));
        *known = Some(Arc::clone(&past));
        Ok(past)
    }

    /// Every commit that changed a tile's folder, also on a branch that was joined. The commit that joined it lists no file.
    async fn walk(&self, head: &str) -> Result<Vec<Arc<Walked>>> {
        let out = self.git.says(&[&LOG[..], &["--full-history", head, "--", "widgets/"]].concat()).await?;
        self.look_at(read_log(&out)).await
    }

    /// The commits of a walk with those since, when they are a plain line on top of it.
    async fn walk_on(&self, past: &Past, head: &str) -> Result<Option<Vec<Arc<Walked>>>> {
        let (most, since) = (format!("--max-count={}", ADDED + 1), format!("{}..{head}", past.head));
        // The commit before may be gone.
        let Ok(out) = self.git.says(&[&LOG[..], &[&most, &since, "--"]].concat()).await else { return Ok(None) };
        let added = read_log(&out);
        if added.len() > ADDED || !is_line(&past.head, &added, head) {
            return Ok(None);
        }
        let mut commits = self.look_at(added).await?;
        commits.extend(past.commits.iter().cloned());
        Ok(Some(commits))
    }

    /// Finds out which folders are gone or renamed, and what each says.
    async fn look_at(&self, mut said: Vec<Said>) -> Result<Vec<Arc<Walked>>> {
        said.retain(|said| !said.touched.is_empty());
        let (mut asked, mut folders) = (Vec::new(), HashMap::new());
        for said in &said {
            let sha = &said.commit.sha;
            let after = said.emptied.iter().map(|tile| format!("{sha}:widgets/{tile}"));
            asked.extend(after.chain(said.moved.keys().map(|tile| format!("{sha}^:widgets/{tile}"))));
        }
        for (name, object) in asked.iter().zip(self.git.objects(&asked).await?) {
            folders.insert(name.as_str(), object.is_some_and(|object| object.kind == "tree"));
        }
        let is_there = |name: String| folders.get(name.as_str()).copied().unwrap_or(false);
        let mut walked: Vec<_> = said.into_iter().map(|said| said.settle(is_there)).collect();
        self.read_manifests(&mut walked).await?;
        Ok(walked.into_iter().map(Arc::new).collect())
    }

    async fn read_manifests(&self, walked: &mut [Walked]) -> Result<()> {
        let at = |sha: &str, tile: &TileName, change: &Change| format!("{sha}{}:widgets/{tile}/widget.json", if change.is_gone { "^" } else { "" });
        let names: Vec<_> = walked.iter().flat_map(|walked| walked.tiles.iter().map(move |(tile, change)| at(&walked.commit.sha, tile, change))).collect();
        let objects = self.git.objects(&names).await?;
        let sizes: BTreeMap<_, _> =
            objects.iter().flatten().filter(|object| object.kind == "blob" && object.size <= MANIFEST_MAX).map(|object| (object.name.as_str(), object.size)).collect();
        let mut told = HashMap::new();
        for some in in_lots(sizes, |(_, size)| *size) {
            let manifests = self.git.contents(some.into_iter().map(|(name, _)| name)).await?;
            told.extend(manifests.into_iter().map(|(name, manifest)| (name, Told::read(&manifest))));
        }
        let changes = walked.iter_mut().flat_map(|walked| walked.tiles.values_mut());
        for (change, object) in changes.zip(&objects) {
            change.told = object.as_ref().and_then(|object| told.get(&object.name)).cloned().unwrap_or_default();
        }
        Ok(())
    }
}

impl Said {
    fn settle(self, is_there: impl Fn(String) -> bool) -> Walked {
        let Self { commit, touched, emptied, moved, .. } = self;
        let mut tiles: BTreeMap<_, _> = touched.into_iter().map(|tile| (tile, Change::default())).collect();
        for tile in emptied {
            let is_gone = !is_there(format!("{}:widgets/{tile}", commit.sha));
            tiles.entry(tile).or_default().is_gone = is_gone;
        }
        for (tile, from) in moved {
            // Files that were moved into a tile that was there before do not make it another one.
            if is_there(format!("{}^:widgets/{tile}", commit.sha)) {
                continue;
            }
            let free = from.into_iter().filter(|(from, _)| tiles.get(from).is_some_and(|from| from.is_gone && !from.is_renamed));
            // The one that most of its files are from.
            let Some((was, _)) = free.rev().max_by_key(|(_, files)| *files) else { continue };
            tiles.entry(was.clone()).or_default().is_renamed = true;
            tiles.entry(tile).or_default().was = Some(was);
        }
        Walked { commit, tiles }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::super::tests::Workspace;
    use super::*;

    fn tile(name: &str) -> TileName {
        name.try_into().unwrap()
    }

    /// Each version of a tile: the commit's message, the name then, and what the manifest says.
    fn versions(past: &Past, name: &str) -> Vec<(String, String, Option<i64>)> {
        past.versions(&tile(name))
            .map(|version| (version.commit.message.clone(), format!("{}{}", version.name, if version.is_gone { " is gone" } else { "" }), version.told.data_version))
            .collect()
    }

    fn version(message: &str, name: &str, data: Option<i64>) -> (String, String, Option<i64>) {
        (message.into(), name.into(), data)
    }

    #[tokio::test]
    async fn a_tile_is_followed_through_its_names() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        workspace.write("widgets/clock/index.html", &"<p>tick</p>\n".repeat(20));
        workspace.write("widgets/clock/widget.json", r#"{"title":" A clock ","dataVersion":2}"#);
        workspace.write("widgets/other/widget.json", r#"{"title":"Other"}"#);
        workspace.write("widgets/Not a name/widget.json", "{}");
        workspace.commit("Make it");
        let repository = &workspace.repository;
        let first = repository.past(&repository.latest().await.unwrap().unwrap()).await.unwrap();
        assert_eq!(versions(&first, "clock"), [version("Make it", "clock", Some(2))]);

        fs::rename(workspace.path("widgets/clock"), workspace.path("widgets/watch")).unwrap();
        workspace.commit("Rename it");
        workspace.write("widgets/watch/widget.json", "no json");
        workspace.commit("Break it");
        fs::remove_dir_all(workspace.path("widgets/other")).unwrap();
        workspace.commit("Remove the other");
        workspace.write("notes.txt", "no tile's");
        workspace.commit("Something else");
        let head = repository.latest().await.unwrap().unwrap();
        let expect = |past: &Past| {
            assert_eq!(versions(past, "watch"), [version("Break it", "watch", None), version("Rename it", "watch", Some(2)), version("Make it", "clock", Some(2))]);
            assert_eq!(versions(past, "other"), [version("Remove the other", "other is gone", Some(1)), version("Make it", "other", Some(1))]);
            let removed: Vec<_> = past.removed().map(|(name, version)| (name.to_string(), version.commit.message.clone(), version.told.title.clone())).collect();
            assert_eq!(removed, [("other".into(), "Remove the other".into(), Some("Other".into()))], "a tile with another name is not removed");
            let sha = workspace.git(&["rev-parse", "HEAD~3"]);
            assert_eq!(past.changed()[sha.trim()], [&tile("clock"), &tile("watch")]);
        };
        // Once from the commits since, and once from all of them.
        let past = repository.past(&head).await.unwrap();
        assert!(Arc::ptr_eq(past.commits.last().unwrap(), first.commits.last().unwrap()), "what was walked is not walked again");
        expect(&past);
        *repository.past.lock().await = None;
        expect(&repository.past(&head).await.unwrap());
        assert!(Arc::ptr_eq(&repository.past(&head).await.unwrap(), &repository.past(&head).await.unwrap()));
    }

    #[tokio::test]
    async fn a_past_that_was_rewritten_or_joined_is_walked_again() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let (repository, head) = (&workspace.repository, async || workspace.repository.latest().await.unwrap().unwrap());
        workspace.write("widgets/a/widget.json", "{}");
        workspace.commit("One");
        repository.past(&head().await).await.unwrap();
        workspace.git(&["commit", "--quiet", "--amend", "-m", "Another"]);
        assert_eq!(versions(&repository.past(&head().await).await.unwrap(), "a"), [version("Another", "a", Some(1))]);
        workspace.git(&["switch", "--quiet", "-c", "aside"]);
        workspace.write("widgets/b/widget.json", "{}");
        workspace.commit("On a branch");
        workspace.git(&["switch", "--quiet", "main"]);
        workspace.write("widgets/a/widget.json", "{ }");
        workspace.commit("Two");
        repository.past(&head().await).await.unwrap();
        workspace.git(&["merge", "--quiet", "--no-edit", "aside"]);
        let past = repository.past(&head().await).await.unwrap();
        assert_eq!((versions(&past, "b").len(), versions(&past, "a").len(), versions(&past, "c").len()), (1, 2, 0));
        let commits = repository.commits(&head().await, 2).await.unwrap();
        assert_eq!((commits.len(), commits[0].message.as_str(), commits[0].author.as_str()), (2, "Merge branch 'aside'", "Board workspace"));
    }
}
