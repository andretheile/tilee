//! What the runs of the agents leave in the repository: what the builder changed is committed when its run is over, and what
//! the assistant changed is put back.
//!
//! A run of the assistant may change what is not here, such as the contents of tiles, and its notes, which git does not see.
//! Everything else in the folder is afterwards as it was when the run began. A file that is new since then is moved to a
//! folder of its own below `.board/`, as somebody else may have made it: nothing is deleted. What the runner changes for the
//! person meanwhile counts as having been so all along. While the builder works too, nobody can tell whose a change is, and
//! nothing is put back.
//!
//! What git ignores is not looked at. That goes by the rules from before the run, so that none can hide a file by a rule of
//! its own: git's own files of rules are put back first, a `.gitignore` is put back like any file, and a new one is found
//! even when it ignores itself.

use std::collections::BTreeSet;
use std::sync::{Mutex, MutexGuard, PoisonError};

use tilee_workspace::refusal::{Refusal, Result};
use tilee_workspace::repo::Read;
use tokio::sync::watch;

use super::files::Write;
use super::git::Git;
use super::{NOTES, Repository, Turn};

/// Files of git's own that say what it ignores and how it reads a file.
const RULES: [&str; 2] = [".git/info/exclude", ".git/info/attributes"];
const IGNORED: &str = ".gitignore";
/// The patterns that a look for new rules goes by, for as long as it takes.
const PATTERNS: &str = ".git/board-ignored";
/// Below it is a folder for the new files of each run that made some.
const STRAYS: &str = ".board";
/// A `.gitignore` that is put back may show more files. More often than this it is not looked again.
const ROUNDS: usize = 3;
const UNDO: &str = "Undo changes an assistant run made";

/// The runs that are going in the repository.
#[derive(Default)]
pub struct Runs {
    going: watch::Sender<Going>,
    /// What a run of the assistant found. Whoever changes it has the turn.
    found: Mutex<Option<Found>>,
}

#[derive(Clone, Copy, Default)]
struct Going {
    builder: bool,
    assistant: bool,
}

/// The repository as it was when a run of the assistant began.
struct Found {
    run: String,
    /// The folder, as a tree of git's.
    tree: String,
    commit: String,
    rules: Vec<(&'static str, Read)>,
    /// What was ignored. A folder has a slash at its end.
    ignored: Vec<String>,
}

/// A run of the builder that is going, by the commit that it began on.
pub struct Building(Option<String>);

/// What a run of the builder left.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Built {
    /// The latest commit, if there was none like it before the run.
    pub commit: Option<String>,
    /// The paths of the files that its commits changed.
    pub changed: Vec<String>,
}

/// What a run of the assistant had changed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct PutBack {
    pub files: Vec<String>,
    /// The folder that those of them are in which were new, and which these are.
    pub strays: Option<(String, Vec<String>)>,
}

impl Runs {
    fn found(&self) -> MutexGuard<'_, Option<Found>> {
        self.found.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn is(&self, change: impl FnOnce(&mut Going)) {
        self.going.send_modify(change);
    }
}

impl Going {
    fn any(self) -> bool {
        self.builder || self.assistant
    }
}

impl Repository {
    /// Waits until no run is going in it.
    pub async fn is_quiet(&self) {
        let _ = self.runs.going.subscribe().wait_for(|going| !going.any()).await;
    }

    /// A run of the builder begins, once nobody puts anything back any more.
    pub async fn begin_to_build(&self) -> Building {
        let _turn = self.turn().await;
        self.runs.is(|going| going.builder = true);
        *self.runs.found() = None;
        Building(self.git.latest().await.ok())
    }

    /// It is over. Whatever is changed in the folder is committed.
    pub async fn is_built(&self, Building(before): Building, message: &str) -> Built {
        let _turn = self.turn().await;
        self.runs.is(|going| going.builder = false);
        if let Err(refusal) = self.git.commit_everything(message).await {
            self.log.warn("run.commit-failed", &[("error", &refusal)]);
        }
        let Some(commit) = self.git.latest().await.ok().filter(|now| Some(now) != before.as_ref()) else { return Built::default() };
        let changed = match &before {
            Some(before) => self.git.says(&["diff-tree", "-r", "-z", "--no-renames", "--name-only", before, &commit]).await,
            None => Ok(String::new()),
        };
        let changed = changed.unwrap_or_else(|refusal| {
            self.log.warn("run.changes-unknown", &[("error", &refusal)]);
            String::new()
        });
        Built { commit: Some(commit), changed: listed(&changed) }
    }

    /// It is over, and only tried something: what it left is in the next commit of the builder's.
    pub async fn has_tried(&self, Building(_): Building) {
        let _turn = self.turn().await;
        self.runs.is(|going| going.builder = false);
    }

    /// A run of the assistant begins.
    pub async fn begin_to_assist(&self, run: &str) {
        let _turn = self.turn().await;
        self.runs.is(|going| going.assistant = true);
        let is_builder_there = self.runs.going.borrow().builder;
        let found =
            if is_builder_there { None } else { self.look(run).await.inspect_err(|refusal| self.log.warn("run.check-unavailable", &[("run", &run), ("error", refusal)])).ok() };
        *self.runs.found() = found;
    }

    /// It is over, and everything is put back that it changed.
    pub async fn has_assisted(&self, run: &str) -> PutBack {
        let _turn = self.turn().await;
        self.runs.is(|going| going.assistant = false);
        let Some(found) = self.runs.found().take() else {
            let why = "the builder worked at the same time, or it is not known how the folder was; nobody can tell whose a change is, so all of them stay";
            self.log.info("run.check-skipped", &[("run", &run), ("reason", &why)]);
            return PutBack::default();
        };
        let mut done = PutBack::default();
        if let Err(refusal) = self.put_back(&found, &mut done).await {
            self.log.warn("run.check-failed", &[("run", &run), ("error", &refusal)]);
        }
        if !done.files.is_empty() {
            let some = done.files.iter().take(20).map(String::as_str).collect::<Vec<_>>().join(",");
            self.log.warn("run.reverted", &[("run", &run), ("files", &done.files.len()), ("paths", &some)]);
        }
        done
    }

    async fn look(&self, run: &str) -> Result<Found> {
        let commit = self.git.latest().await?;
        let rules = RULES.into_iter().zip(self.files.read_all(RULES).await?).filter_map(|(path, rule)| Some((path, rule.ok()?))).collect();
        let ignored = self.git.says(&["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]).await?;
        Ok(Found { run: run.to_owned(), tree: self.tree_now().await?, commit, rules, ignored: listed(&ignored) })
    }

    /// The folder as a tree: every file that git has or does not ignore, as it is now.
    ///
    /// It is put together in an index that knows no file's times. With these, a file would count as the one of before that
    /// was changed within the same second and has the same size.
    async fn tree_now(&self) -> Result<String> {
        let held = self.git.says(&["ls-files", "--stage", "-z"]).await?;
        let held = held.split_inclusive('\0').filter(|entry| entry.split('\t').next().is_some_and(|about| about.ends_with(" 0"))).collect::<String>();
        self.tree(async |git| {
            if !held.is_empty() {
                git.given(&["update-index", "-z", "--index-info"], held.into()).await?;
            }
            git.says(&["add", "--all"]).await
        })
        .await
    }

    /// The tree that `make` puts together in an index of its own.
    async fn tree(&self, make: impl AsyncFnOnce(&Git) -> Result<String>) -> Result<String> {
        let (git, index) = self.git.beside();
        // One of a runner that was stopped in the middle would be gone on with.
        let clear = async || {
            for path in [index.clone(), format!("{index}.lock")] {
                self.files.remove(&path).await?;
            }
            Ok::<_, Refusal>(())
        };
        clear().await?;
        let made = make(&git).await;
        let tree = if made.is_ok() { git.says(&["write-tree"]).await } else { made };
        clear().await?;
        Ok(tree?.trim().to_owned())
    }

    /// The paths that are not as the run found them, and whether each is new.
    async fn changes(&self, found: &Found) -> Result<Vec<(String, bool)>> {
        let now = self.tree_now().await?;
        let changed = self.git.says(&["diff-tree", "-r", "-z", "--no-renames", "--name-status", &found.tree, &now]).await?;
        let changed = listed(&changed);
        // One after another, a letter for what became of it and the path.
        let mut changes: Vec<_> = changed.chunks_exact(2).map(|change| (change[1].clone(), change[0] == "A")).filter(|(path, is_new)| found.counts(path, *is_new)).collect();
        for path in self.new_rules(found).await? {
            if changes.iter().all(|(known, _)| *known != path) {
                changes.push((path, true));
            }
        }
        Ok(changes)
    }

    /// The new files of rules for what git ignores. One of them can hide itself, and every other file beside it, from git.
    async fn new_rules(&self, found: &Found) -> Result<Vec<String>> {
        let known = found.ignored.iter().filter_map(|path| pattern(path));
        let patterns = [NOTES.to_owned(), format!("/{STRAYS}/stray-*/")].into_iter().chain(known).collect::<Vec<_>>().join("\n");
        self.files.write(&[Write::shared(PATTERNS, patterns + "\n")]).await?;
        let from = format!("--exclude-from={}", self.folder.join(PATTERNS).display());
        let others = self.git.says(&["ls-files", "-z", "--others", &from]).await;
        self.files.remove(PATTERNS).await?;
        let is_rules = |path: &String| path.rsplit('/').next() == Some(IGNORED) && found.counts(path, true);
        let rules: Vec<_> = listed(&others?).into_iter().filter(is_rules).collect();
        if rules.is_empty() {
            return Ok(rules);
        }
        let before: BTreeSet<_> = listed(&self.git.says(&["ls-tree", "-r", "-z", "--name-only", "--full-tree", &found.tree]).await?).into_iter().collect();
        Ok(rules.into_iter().filter(|path| !before.contains(path)).collect())
    }

    async fn put_back(&self, found: &Found, done: &mut PutBack) -> Result<()> {
        self.put_rules_back(found).await?;
        let mut files = BTreeSet::new();
        for _ in 0..ROUNDS {
            let (new, changed): (Vec<_>, Vec<_>) = self.changes(found).await?.into_iter().partition(|(_, is_new)| *is_new);
            if new.is_empty() && changed.is_empty() {
                break;
            }
            files.extend(new.iter().chain(&changed).map(|(path, _)| path.clone()));
            done.files = files.iter().cloned().collect();
            // First what is new: a folder may be where a file was.
            if !new.is_empty() {
                let new = new.into_iter().map(|(path, _)| path).collect();
                let (folder, earlier) = done.strays.take().unzip();
                let strayed = self.files.stray(new, STRAYS, &format!("stray-{}", found.run), folder).await?;
                let moved: Vec<_> = earlier.into_iter().flatten().chain(strayed.moved).collect();
                done.strays = (!moved.is_empty()).then_some((strayed.folder, moved));
            }
            if !changed.is_empty() {
                let changed = changed.iter().flat_map(|(path, _)| [path, "\0"]).collect::<String>();
                self.git.given(&["restore", &format!("--source={}", found.tree), "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], changed.into()).await?;
            }
        }
        self.undo(found, &files).await
    }

    async fn put_rules_back(&self, found: &Found) -> Result<()> {
        for ((path, before), now) in found.rules.iter().zip(self.files.read_all(found.rules.iter().map(|(path, _)| *path)).await?) {
            if now.is_ok_and(|now| is_same(&now, before)) {
                continue;
            }
            match before {
                Read::Missing => self.files.remove(path).await?,
                Read::File { data, mode, .. } => {
                    self.files.remove(path).await?;
                    self.files.write(&[Write { path: (*path).to_owned(), data: data.0.clone(), mode: *mode }]).await?;
                }
                Read::Link { target } => {
                    self.files.remove(path).await?;
                    self.files.link(path, target).await?;
                }
                // It was nothing that git reads.
                Read::Dir | Read::Other => {}
            }
        }
        Ok(())
    }

    /// Where the assistant committed what is put back now, there is a commit that takes it back too.
    async fn undo(&self, found: &Found, files: &BTreeSet<String>) -> Result<()> {
        let latest = self.git.latest().await?;
        if files.is_empty() || latest == found.commit {
            return Ok(());
        }
        let committed = listed(&self.git.says(&["diff-tree", "-r", "-z", "--no-renames", "--name-only", &found.commit, &latest]).await?);
        let committed = committed.iter().filter(|path| files.contains(*path)).flat_map(|path| [path, "\0"]).collect::<String>();
        if committed.is_empty() {
            return Ok(());
        }
        let these = ["--pathspec-from-file=-", "--pathspec-file-nul"];
        self.git.given(&["add", "--all", these[0], these[1]], committed.clone().into()).await?;
        // The runner may have committed them for the person as they are.
        if self.git.agrees(&["diff", "--cached", "--quiet"]).await? {
            return Ok(());
        }
        self.git.given(&["commit", "--quiet", &format!("--message={UNDO}"), these[0], these[1]], committed.into()).await?;
        self.log.warn("run.undo-commit", &[("run", &found.run), ("reason", &"the assistant committed by itself")]);
        Ok(())
    }
}

impl Turn<'_> {
    /// Whether an agent works in the repository now.
    pub fn has_run(&self) -> bool {
        self.runs.going.borrow().any()
    }

    /// Whether the builder does, which has whatever is changed in the folder in its commit.
    pub fn is_being_built(&self) -> bool {
        self.runs.going.borrow().builder
    }

    /// The runner changed what is at these paths for the person: a run of the assistant that is going found it so.
    pub(super) async fn adopt(&self, paths: impl IntoIterator<Item = &str>) {
        let Some(tree) = self.runs.found().as_ref().map(|found| found.tree.clone()) else { return };
        let paths = paths.into_iter().map(|path| if path.is_empty() { "." } else { path }).collect();
        match self.tree_with(&tree, paths).await {
            Ok(tree) => {
                if let Some(found) = &mut *self.runs.found() {
                    found.tree = tree;
                }
            }
            Err(refusal) => self.log.warn("run.check-adopt-failed", &[("error", &refusal)]),
        }
    }
}

impl Repository {
    /// A tree with what is at these paths in the folder now.
    async fn tree_with(&self, tree: &str, paths: Vec<&str>) -> Result<String> {
        let mut there = Vec::new();
        for path in &paths {
            if *path == "." || self.files.look(path).await?.is_some() {
                there.push(*path);
            }
        }
        let these = ["--pathspec-from-file=-", "--pathspec-file-nul"];
        self.tree(async |git| {
            git.says(&["read-tree", tree]).await?;
            git.given(&["rm", "-r", "--force", "--quiet", "--cached", "--ignore-unmatch", these[0], these[1]], paths.join("\0").into()).await?;
            if there.is_empty() { Ok(String::new()) } else { git.given(&["add", "--all", these[0], these[1]], there.join("\0").into()).await.map(|_| String::new()) }
        })
        .await
    }
}

impl Found {
    /// Whether a change at a path is one to put back: not in the notes, nor among what earlier runs left, and not of a file
    /// that was there and ignored before.
    fn counts(&self, path: &str, is_new: bool) -> bool {
        let was_ignored = || self.ignored.iter().any(|ignored| if ignored.ends_with('/') { path.starts_with(ignored.as_str()) } else { path == ignored });
        let is_note = path.starts_with(NOTES.trim_start_matches('/'));
        !is_note && !(is_new && (path.starts_with(&format!("{STRAYS}/stray-")) || was_ignored()))
    }
}

/// What git lists with `-z`.
fn listed(said: &str) -> Vec<String> {
    said.split('\0').filter(|part| !part.is_empty()).map(str::to_owned).collect()
}

/// A path as a line of a `.gitignore` that is about this path alone. There is none for one with an end of a line in it.
fn pattern(path: &str) -> Option<String> {
    if path.contains(['\n', '\r']) || path.ends_with(' ') {
        return None;
    }
    let quoted: String = path.chars().flat_map(|letter| [r"\*?[]!#".contains(letter).then_some('\\'), Some(letter)]).flatten().collect();
    Some(format!("/{quoted}"))
}

fn is_same(one: &Read, other: &Read) -> bool {
    match (one, other) {
        (Read::Missing, Read::Missing) => true,
        (Read::File { data: one, .. }, Read::File { data: other, .. }) => one.0 == other.0,
        (Read::Link { target: one }, Read::Link { target: other }) => one == other,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::super::tests::Workspace;
    use super::*;
    use crate::repo::{EXCLUDED, Edit};

    async fn workspace() -> Workspace {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        workspace.write("widgets/a/index.html", "a");
        workspace.write("widgets/a/old.txt", "old");
        workspace.commit("a");
        workspace
    }

    fn back(files: &[&str], strays: Option<(&str, &[&str])>) -> PutBack {
        let own = |paths: &[&str]| paths.iter().map(|&path| path.to_owned()).collect();
        PutBack { files: own(files), strays: strays.map(|(folder, paths)| (folder.to_owned(), own(paths))) }
    }

    #[tokio::test]
    async fn what_the_assistant_changed_is_put_back() {
        let workspace = workspace().await;
        workspace.write("widgets/a/index.html", "not committed yet");
        workspace.write("notes.txt", "somebody's");
        workspace.write("node_modules/x", "ignored");
        workspace.write(".gitignore", ".board/\nnode_modules/\n");
        let status = workspace.git(&["status", "--porcelain"]);
        workspace.repository.begin_to_assist("r1").await;
        assert_eq!(workspace.git(&["status", "--porcelain"]), status, "a look changes nothing");

        workspace.write("widgets/a/index.html", "changed after all");
        fs::remove_file(workspace.path("widgets/a/old.txt")).unwrap();
        workspace.write("widgets/a/old.txt/now a folder", "x");
        fs::remove_file(workspace.path("notes.txt")).unwrap();
        workspace.write("widgets/b/index.html", "new");
        workspace.write("node_modules/y", "stays");
        workspace.write("memory/board/note.md", "stays too");
        let done = workspace.repository.has_assisted("r1").await;
        let (new, stray) = (["widgets/a/old.txt/now a folder", "widgets/b/index.html"], ".board/stray-r1");
        assert_eq!(done, back(&["notes.txt", "widgets/a/index.html", "widgets/a/old.txt", new[0], new[1]], Some((stray, &new))));
        assert_eq!(
            (workspace.read("widgets/a/index.html"), workspace.read("widgets/a/old.txt"), workspace.read("notes.txt")),
            ("not committed yet".into(), "old".into(), "somebody's".into())
        );
        assert_eq!((workspace.read(&format!("{stray}/{}", new[1])), workspace.path("widgets/b").exists()), ("new".into(), false));
        assert_eq!((workspace.read("node_modules/y"), workspace.read("memory/board/note.md")), ("stays".into(), "stays too".into()));
        assert_eq!((workspace.git(&["status", "--porcelain"]), workspace.commits()[0].as_str()), (status, "a"));

        workspace.repository.begin_to_assist("r2").await;
        assert_eq!(workspace.repository.has_assisted("r2").await, PutBack::default());
        assert_eq!(workspace.repository.has_assisted("r2").await, PutBack::default(), "it is known no more how it was");
    }

    #[tokio::test]
    async fn the_assistant_cannot_hide_a_file() {
        let workspace = workspace().await;
        let excluded = workspace.read(EXCLUDED);
        let hides = async |run: &str, hide: &dyn Fn(&Workspace)| {
            workspace.repository.begin_to_assist(run).await;
            hide(&workspace);
            workspace.write("widgets/a/hidden.txt", "x");
            let done = workspace.repository.has_assisted(run).await;
            assert!(!workspace.path("widgets/a/hidden.txt").exists(), "{run}");
            assert_eq!((workspace.read(EXCLUDED), workspace.git(&["status", "--porcelain"])), (excluded.clone(), String::new()), "{run}");
            done.files
        };
        assert_eq!(hides("rules", &|workspace| workspace.write(".gitignore", ".board/\nhidden.txt\n")).await, [".gitignore", "widgets/a/hidden.txt"]);
        assert_eq!(hides("itself", &|workspace| workspace.write("widgets/a/.gitignore", "*\n")).await, ["widgets/a/.gitignore", "widgets/a/hidden.txt"]);
        assert_eq!(hides("exclude", &|workspace| workspace.write(EXCLUDED, "hidden.txt\n")).await, ["widgets/a/hidden.txt"]);
        let link = |workspace: &Workspace| {
            fs::remove_file(workspace.path(EXCLUDED)).unwrap();
            workspace.write("widgets/a/all.txt", "*");
            std::os::unix::fs::symlink("../../widgets/a/all.txt", workspace.path(EXCLUDED)).unwrap();
        };
        assert_eq!(hides("link", &link).await, ["widgets/a/all.txt", "widgets/a/hidden.txt"]);
        assert!(!workspace.path(EXCLUDED).is_symlink());
        let left: Vec<_> =
            fs::read_dir(workspace.path(".git")).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).filter(|name| name.contains("board")).collect();
        assert_eq!(left, [""; 0], "nothing of the look is left");
    }

    #[tokio::test]
    async fn what_the_assistant_committed_is_taken_back() {
        let workspace = workspace().await;
        workspace.repository.begin_to_assist("r").await;
        workspace.write("widgets/a/index.html", "mine now");
        workspace.write("widgets/c/index.html", "new");
        workspace.commit("I should not");
        let done = workspace.repository.has_assisted("r").await;
        assert_eq!(done, back(&["widgets/a/index.html", "widgets/c/index.html"], Some((".board/stray-r", &["widgets/c/index.html"]))));
        assert_eq!(workspace.commits()[..2], [UNDO, "I should not"]);
        assert_eq!((workspace.git(&["diff", "HEAD~2", "HEAD"]), workspace.git(&["status", "--porcelain"])), (String::new(), String::new()));
    }

    #[tokio::test]
    async fn what_the_person_changes_meanwhile_stays() {
        let workspace = workspace().await;
        let repository = &workspace.repository;
        repository.begin_to_assist("r").await;
        workspace.write("widgets/a/index.html", "the assistant's");
        workspace.write("theme.json", "the assistant's");
        {
            let turn = repository.turn().await;
            assert!(turn.has_run() && !turn.is_being_built());
            turn.write("theme.json", "the person's").await.unwrap();
            turn.write("board.json", "the person's").await.unwrap();
            turn.commit(&[Edit::Write(Write::shared("widgets/b/index.html", "b")), Edit::Remove("widgets/a/old.txt".into())], "library", "Take b").await.unwrap().unwrap();
            turn.write("gone.txt", "").await.unwrap();
            turn.remove("gone.txt").await.unwrap();
        }
        workspace.write("board.json", "the assistant's");
        assert_eq!(repository.has_assisted("r").await, back(&["board.json", "widgets/a/index.html"], None));
        assert_eq!((workspace.read("theme.json"), workspace.read("board.json")), ("the person's".into(), "the person's".into()));
        assert_eq!((workspace.read("widgets/b/index.html"), workspace.read("widgets/a/index.html"), workspace.path("widgets/a/old.txt").exists()), ("b".into(), "a".into(), false));
        assert_eq!(workspace.commits()[0], "Take b");

        // The whole board goes back to an earlier commit.
        repository.begin_to_assist("r").await;
        let turn = repository.turn().await;
        turn.save("Save").await.unwrap();
        let tree = workspace.git(&["rev-parse", "HEAD~2^{tree}"]).trim().to_owned();
        turn.commit(&[Edit::Folder { path: String::new(), tree }], "restore", "Back").await.unwrap().unwrap();
        drop(turn);
        assert_eq!(repository.has_assisted("r").await, PutBack::default());
        assert_eq!(workspace.commits()[..2], ["Back", "Save"]);
        assert!(workspace.path("widgets/a/old.txt").exists() && !workspace.path("widgets/b").exists());
    }

    #[tokio::test]
    async fn the_builders_changes_are_committed_and_nothing_is_put_back_beside_it() {
        let workspace = workspace().await;
        let repository = &workspace.repository;
        let building = repository.begin_to_build().await;
        assert_eq!(repository.is_built(building, "Nothing").await, Built::default());

        repository.begin_to_assist("r").await;
        let building = repository.begin_to_build().await;
        assert!(repository.turn().await.is_being_built());
        workspace.write("widgets/a/index.html", "whose?");
        assert_eq!(repository.has_assisted("r").await, PutBack::default());
        workspace.commit("One of its own");
        fs::remove_file(workspace.path("widgets/a/old.txt")).unwrap();
        workspace.write("playbooks/a.md", "new");
        let built = repository.is_built(building, "Change a").await;
        assert_eq!(built.changed, ["playbooks/a.md", "widgets/a/index.html", "widgets/a/old.txt"]);
        assert_eq!(
            (built.commit.unwrap(), &workspace.commits()[..2]),
            (workspace.git(&["rev-parse", "HEAD"]).trim().to_owned(), &["Change a".to_owned(), "One of its own".into()][..])
        );
        repository.is_quiet().await;
        assert!(!repository.turn().await.has_run());
    }
}
