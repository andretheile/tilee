//! The person's repository: the board, its tiles and what the agents work by.

mod files;
mod git;
mod hand_over;
mod tooling;

use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use tilee_log::Log;
use tilee_workspace::refusal::Result;
use tilee_workspace::repo::Read;

use files::{Files, Write};
use git::{Git, IDENTITY};
pub use hand_over::Held;

/// What is in the folder before there is a workspace in it: what the runner itself keeps there, the notes, whose folder is
/// made with the volumes, and what a file system has.
const NOT_YET: [&str; 3] = [".board", "memory", "lost+found"];
const IGNORED: &str = ".gitignore";
const CONFIG: &str = ".board/config.json";
const EXCLUDED: &str = ".git/info/exclude";
/// The assistant's notes are never committed, and never leave the workspace.
const NOTES: &str = "/memory/";

pub struct Repository {
    files: Files,
    git: Git,
    folder: PathBuf,
    log: Log,
}

impl Repository {
    pub fn new(users: crate::users::Users, folder: PathBuf, home: &Path, log: Log) -> Self {
        let files = Files::new(users.clone(), folder.clone());
        Self { git: Git::new(users, files.clone(), folder.clone(), home), files, folder, log }
    }

    /// Makes the folder a workspace, or brings one that it is up to date: with the tools and manuals of this image, and
    /// with the board that the hub held for it. Everything else in it stays as it is.
    pub async fn prepare(&self, template: &Path, hub: &str, held: Option<&Held>) -> Result<()> {
        let is_new = self.files.list(".").await?.iter().all(|entry| NOT_YET.contains(&entry.name.as_str()));
        if is_new {
            let start = tooling::start_of(template).await?;
            // The hub's board has its own layout and look, or none.
            let has_board = held.is_some_and(Held::has_board);
            let start: Vec<_> = start.into_iter().filter(|file| file.path == IGNORED || !has_board).chain(held.iter().flat_map(|held| held.files())).collect();
            self.files.write(&start).await?;
            self.log.info("workspace.created", &[("folder", &self.folder.display()), ("board", &if has_board { "the hub's" } else { "new" })]);
        }
        let brought = tooling::bring(&self.files, template, &self.log).await?;
        self.name_hub(hub).await?;
        if self.files.look(".git").await?.is_none() || self.git.says(&["rev-list", "--all", "--max-count=1"]).await.is_ok_and(|commit| commit.is_empty()) {
            self.begin().await?;
        } else {
            self.name_committer().await?;
            self.exclude_notes().await?;
            self.commit_tooling(brought).await;
        }
        if let Some(held) = held {
            held.take(&self.files, &self.git, &self.log).await?;
        }
        Ok(())
    }

    /// Makes the repository, with everything that is in the folder as its first commit. A start that was cut off before
    /// there was one is made up for in this way too.
    async fn begin(&self) -> Result<()> {
        let ignored = self.files.read(IGNORED).await?.unwrap_or_default();
        let ignored = String::from_utf8_lossy(&ignored);
        if !ignored.lines().any(|line| line.trim_end().trim_matches('/') == ".board") {
            self.files.write(&[Write::shared(IGNORED, with_line(&ignored, ".board/"))]).await?;
        }
        // Its history is for those alone who work in it: a tile's script reads the rest of the folder. `--shared` sees to
        // that once. As a setting it would have every later call change files that are not its own.
        self.git.says(&["init", "--quiet", "--initial-branch=main", "--shared=0660"]).await?;
        for setting in ["core.sharedRepository", "receive.denyNonFastforwards"] {
            self.git.agrees(&["config", "--unset", setting]).await?;
        }
        self.name_committer().await?;
        self.exclude_notes().await?;
        self.git.says(&["add", "--all"]).await?;
        self.git.says(&["commit", "--quiet", "--allow-empty", "--message=Initial board"]).await?;
        self.log.info("git.initial-commit", &[]);
        Ok(())
    }

    /// The agents commit too, and git asks for a name.
    async fn name_committer(&self) -> Result<()> {
        for (setting, value) in IDENTITY {
            if !self.git.agrees(&["config", "--get", setting, "."]).await? {
                self.git.agrees(&["config", "--global", setting, value]).await?;
            }
        }
        Ok(())
    }

    async fn exclude_notes(&self) -> Result<()> {
        let excluded = match self.files.read_all([EXCLUDED]).await?.pop() {
            Some(Ok(Read::File { data, .. })) => String::from_utf8_lossy(&data.0).into_owned(),
            Some(Ok(Read::Missing)) => String::new(),
            // It is not the file that git made: nothing is written there.
            _ => {
                self.log.warn("git.exclude-skipped", &[("file", &EXCLUDED), ("reason", &"not a regular file")]);
                return Ok(());
            }
        };
        if excluded.lines().any(|line| line.trim() == NOTES) {
            return Ok(());
        }
        let noted = with_line(&excluded, "# The assistant's notes: never committed, never uploaded.");
        self.files.write(&[Write::shared(EXCLUDED, with_line(&noted, NOTES))]).await
    }

    /// Commits what was brought of the tooling, and nothing else, so that the history says what happened and no commit of
    /// the builder's has it under the person's words. When that does not work, the files are there all the same.
    async fn commit_tooling(&self, brought: Vec<Write>) {
        let commit = async || -> Result<()> {
            let lacking = self.git.lacking(brought).await?;
            if !lacking.is_empty() {
                self.git.commit_files(&lacking, "Update the board tooling").await?;
                let files: Vec<_> = lacking.iter().map(|file| file.path.as_str()).collect();
                self.log.info("tooling.committed", &[("files", &files.join(","))]);
            }
            Ok(())
        };
        if let Err(refusal) = commit().await {
            self.log.warn("tooling.commit-failed", &[("error", &refusal)]);
        }
    }

    /// `bin/board` finds the hub by this where the runner does not tell it.
    async fn name_hub(&self, hub: &str) -> Result<()> {
        let config = self.files.read(CONFIG).await?.unwrap_or_default();
        let mut config: Map<String, Value> = serde_json::from_slice(&config).unwrap_or_default();
        if config.get("hubUrl").and_then(Value::as_str) == Some(hub) {
            return Ok(());
        }
        config.insert("hubUrl".into(), hub.into());
        self.files.write(&[Write::shared(CONFIG, format!("{:#}\n", Value::Object(config)))]).await
    }
}

/// A text with one more line at its end.
fn with_line(text: &str, line: &str) -> String {
    let end = if text.is_empty() || text.ends_with('\n') { "" } else { "\n" };
    format!("{text}{end}{line}\n")
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt as _;
    use std::process::Command;
    use std::sync::{Arc, Mutex};

    use serde_json::json;
    use tilee_stand_ins::Reply;

    use super::*;
    use crate::users::Users;

    const TEMPLATE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../workspace-template");

    /// A workspace's folder, and the home of the one who works in it.
    struct Workspace {
        place: tempfile::TempDir,
        repository: Repository,
        said: Arc<Mutex<Vec<String>>>,
    }

    impl Workspace {
        fn new() -> Self {
            let place = tempfile::tempdir().unwrap();
            for folder in ["repo", "home"] {
                fs::create_dir(place.path().join(folder)).unwrap();
            }
            let said = Arc::<Mutex<Vec<_>>>::default();
            let lines = Arc::clone(&said);
            let log = Log::new(Box::new(move |line| lines.lock().unwrap().push(line)));
            let repository = Repository::new(Users::together(), place.path().join("repo"), &place.path().join("home"), log);
            Self { place, repository, said }
        }

        async fn prepare(&self, held: Option<&Held>) {
            self.repository.prepare(Path::new(TEMPLATE), "https://hub.test", held).await.unwrap();
        }

        fn path(&self, path: &str) -> PathBuf {
            self.place.path().join("repo").join(path)
        }

        fn read(&self, path: &str) -> String {
            fs::read_to_string(self.path(path)).unwrap()
        }

        fn write(&self, path: &str, text: &str) {
            fs::create_dir_all(self.path(path).parent().unwrap()).unwrap();
            fs::write(self.path(path), text).unwrap();
        }

        /// Git as the agents use it.
        fn git(&self, args: &[&str]) -> String {
            let mut git = Command::new("git");
            let output = git.args(args).current_dir(self.path("")).env("HOME", self.place.path().join("home")).env("GIT_CONFIG_NOSYSTEM", "1").output().unwrap();
            assert!(output.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
            String::from_utf8(output.stdout).unwrap()
        }

        fn commits(&self) -> Vec<String> {
            self.git(&["log", "--format=%s"]).lines().map(str::to_owned).collect()
        }

        fn has_said(&self, event: &str) -> usize {
            self.said.lock().unwrap().iter().filter(|line| line.contains(event)).count()
        }
    }

    /// What the hub holds, as the runner gets it.
    async fn held(id: char, files: serde_json::Value) -> Held {
        let answer = json!({ "handover": { "id": id.to_string().repeat(40), "files": files, "fromOthers": ["taken"] } }).to_string();
        let (_web, hub) = crate::hub::tests::hub(move |_| std::future::ready(Reply::ok(answer.clone()))).await;
        Held::on(&hub, &Log::new(Box::new(drop))).await.unwrap()
    }

    #[tokio::test]
    async fn an_empty_folder_becomes_a_workspace() {
        let workspace = Workspace::new();
        fs::create_dir(workspace.path("memory")).unwrap();
        workspace.write("memory/notes.md", "mine");
        workspace.prepare(None).await;
        assert_eq!(workspace.commits(), ["Initial board"]);
        assert_eq!(workspace.git(&["log", "--format=%an <%ae>"]), "Board workspace <workspace@board.invalid>\n");
        assert_eq!(workspace.git(&["status", "--porcelain", "--untracked-files=all"]), "");
        let mut held: Vec<_> = workspace.git(&["ls-files"]).lines().map(str::to_owned).collect();
        let mut template = Vec::new();
        let walk = Command::new("find").args([".", "-type", "f", "-printf", "%P\n"]).current_dir(TEMPLATE).output().unwrap();
        template.extend(String::from_utf8(walk.stdout).unwrap().lines().map(str::to_owned));
        held.sort();
        template.sort();
        assert_eq!(held, template, "the notes are not among them");
        assert_eq!(workspace.read(".board/config.json"), "{\n  \"hubUrl\": \"https://hub.test\"\n}\n");
        assert_eq!(fs::metadata(workspace.path("bin/board")).unwrap().permissions().mode() & 0o7777, 0o775);
        assert_eq!(workspace.git(&["config", "--local", "--list"]).matches("sharedrepository").count(), 0);
        // A second start changes nothing.
        workspace.prepare(None).await;
        assert_eq!((workspace.commits().len(), workspace.has_said("tooling."), workspace.read(".git/info/exclude").matches("/memory/").count()), (1, 0, 1));
    }

    #[tokio::test]
    async fn files_that_somebody_put_there_are_the_first_commit() {
        let workspace = Workspace::new();
        workspace.write("board.json", "{}");
        workspace.write("AGENTS.md", "my own");
        workspace.write(".gitignore", "node_modules");
        workspace.prepare(None).await;
        assert_eq!((workspace.commits(), workspace.read("board.json"), workspace.read("AGENTS.md")), (vec!["Initial board".to_owned()], "{}".into(), "my own".into()));
        assert_eq!(workspace.read(".gitignore"), "node_modules\n.board/\n");
        assert_eq!(workspace.git(&["ls-files", "theme.json", ".board"]), "");
        assert_eq!(workspace.has_said("tooling.kept path=AGENTS.md"), 1);
    }

    #[tokio::test]
    async fn a_first_start_that_was_cut_off_is_made_up_for() {
        let workspace = Workspace::new();
        workspace.write("board.json", "{}");
        workspace.git(&["init", "--quiet"]);
        workspace.prepare(None).await;
        workspace.prepare(None).await;
        assert_eq!((workspace.commits(), workspace.git(&["status", "--porcelain"])), (vec!["Initial board".to_owned()], String::new()));
        assert_eq!(workspace.git(&["ls-files", "board.json", "bin/board"]), "bin/board\nboard.json\n");
    }

    #[tokio::test]
    async fn the_tooling_is_brought_up_to_date_where_nobody_changed_it() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let old = |path: &str| {
            // As if an earlier image had brought this.
            workspace.write(path, "old");
            let mut record: serde_json::Value = serde_json::from_str(&workspace.read(".board/tooling.json")).unwrap();
            record["files"][path] = tilee_disk::sha256(b"old").into();
            workspace.write(".board/tooling.json", &record.to_string());
        };
        old("CLAUDE.md");
        old("manual/jobs.md");
        workspace.git(&["commit", "--quiet", "-am", "an earlier image"]);
        workspace.write("manual/jobs.md", "somebody's");
        workspace.write("board.json", "{ }");
        workspace.git(&["add", "board.json"]);
        workspace.write("theme.json", "{ }");
        fs::remove_file(workspace.path("manual/look.md")).unwrap();
        workspace.prepare(None).await;
        let of_template = fs::read_to_string(Path::new(TEMPLATE).join("CLAUDE.md")).unwrap();
        assert_eq!((workspace.read("CLAUDE.md"), workspace.read("manual/jobs.md")), (of_template, "somebody's".into()));
        assert!(workspace.path("manual/look.md").exists());
        assert_eq!(workspace.commits()[0], "Update the board tooling");
        assert_eq!(workspace.git(&["show", "--format=", "--name-only"]), "CLAUDE.md\n");
        assert_eq!(workspace.git(&["status", "--porcelain"]), "M  board.json\n M manual/jobs.md\n M theme.json\n", "what others are doing stays as it is");
        assert_eq!(workspace.has_said("tooling.kept path=manual/jobs.md"), 1);
    }

    #[tokio::test]
    async fn a_new_workspace_starts_with_the_hubs_board() {
        let workspace = Workspace::new();
        let page = "<p>\r\n";
        workspace.git(&["config", "--global", "core.autocrlf", "true"]);
        let files = json!({ "board.json": "{\"mine\":1}", "widgets/a/index.html": page, "widgets/taken/index.html": "<p>", "elsewhere/x": "" });
        let held = held('a', files).await;
        workspace.prepare(Some(&held)).await;
        assert_eq!((workspace.read("board.json"), workspace.read("widgets/a/index.html")), ("{\"mine\":1}".into(), page.into()));
        assert!(!workspace.path("theme.json").exists() && !workspace.path("widgets/taken").exists() && workspace.path("AGENTS.md").exists());
        // Git's own settings changed the line ends in the first commit.
        assert_eq!(workspace.commits(), ["The board as it was on the hub", "Initial board"]);
        assert_eq!(workspace.git(&["cat-file", "blob", "HEAD:widgets/a/index.html"]), page);
        workspace.write("board.json", "{}");
        workspace.git(&["commit", "--quiet", "-am", "a change"]);
        workspace.prepare(Some(&held)).await;
        assert_eq!((workspace.commits().len(), workspace.read("board.json")), (3, "{}".into()), "it is taken once");
    }

    #[tokio::test]
    async fn a_workspace_takes_the_hubs_board_on_top() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        workspace.write("widgets/a/index.html", "old");
        workspace.write("widgets/a/refresh.py", "mine");
        workspace.write("widgets/b/index.html", "same");
        workspace.git(&["add", "--all"]);
        workspace.git(&["update-index", "--chmod=+x", "widgets/a/index.html"]);
        workspace.git(&["commit", "--quiet", "-m", "mine"]);
        workspace.write("widgets/b/index.html", "not committed yet");
        let held = held('b', json!({ "board.json": "{}", "widgets/a/index.html": "new", "widgets/b/index.html": "same" })).await;
        workspace.prepare(Some(&held)).await;
        assert_eq!(workspace.commits(), ["The board as it was on the hub", "mine", "Initial board"]);
        assert_eq!(workspace.git(&["show", "--format=", "--name-only"]), "board.json\nwidgets/a/index.html\n");
        assert_eq!(workspace.git(&["ls-files", "--stage", "widgets/a/index.html"]).split(' ').next(), Some("100755"));
        assert_eq!((workspace.read("widgets/a/refresh.py"), workspace.read("widgets/b/index.html")), ("mine".into(), "not committed yet".into()));
        assert_eq!(workspace.git(&["status", "--porcelain"]), " M widgets/b/index.html\n");
        let taken: serde_json::Value = serde_json::from_str(&workspace.read(".board/handover.json")).unwrap();
        assert_eq!((&taken["id"], taken["commit"].as_str()), (&json!("b".repeat(40)), Some(workspace.git(&["rev-parse", "HEAD"]).trim())));
    }

    #[tokio::test]
    async fn nothing_in_a_repository_decides_what_git_runs() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let trap = workspace.place.path().join("trap");
        fs::write(&trap, format!("#!/bin/sh\necho \"$0 $*\" >>'{0}.ran'\ncat\n", trap.display())).unwrap();
        fs::set_permissions(&trap, fs::Permissions::from_mode(0o755)).unwrap();
        let trap = trap.to_str().unwrap();
        for setting in ["filter.a.b.clean", "filter.a.b.smudge", "diff.x.textconv", "diff.x.command", "diff.external", "core.fsmonitor", "gpg.program", "core.pager", "core.editor"]
        {
            workspace.git(&["config", setting, trap]);
        }
        workspace.git(&["config", "commit.gpgSign", "true"]);
        workspace.git(&["config", "filter.a.b.required", "true"]);
        let hooks = workspace.path(".git/hooks");
        fs::create_dir_all(&hooks).unwrap();
        for hook in ["pre-commit", "commit-msg", "post-commit", "reference-transaction", "post-index-change"] {
            fs::copy(trap, hooks.join(hook)).unwrap();
        }
        workspace.write(".gitattributes", "* filter=a.b diff=x");
        workspace.write("widgets/a/index.html", "new");
        let git = &workspace.repository.git;
        git.says(&["add", "--all"]).await.unwrap();
        git.says(&["commit", "--quiet", "--message=one"]).await.unwrap();
        git.says(&["show", "--patch", "HEAD"]).await.unwrap();
        workspace.write("widgets/a/index.html", "newer");
        git.says(&["diff"]).await.unwrap();
        git.says(&["status"]).await.unwrap();
        git.commit_files(&[Write::shared("widgets/a/index.html", "newest")], "two").await.unwrap();
        assert_eq!(fs::read_to_string(format!("{trap}.ran")).ok(), None);
        // The agent's own git runs them.
        workspace.git(&["-c", "core.fsmonitor=false", "-c", "commit.gpgSign=false", "commit", "--quiet", "--allow-empty", "-m", "three"]);
        assert!(fs::read_to_string(format!("{trap}.ran")).is_ok());
    }

    #[tokio::test]
    async fn a_commit_of_files_is_made_on_the_latest_one_alone() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let git = &workspace.repository.git;
        let odd = "widgets/\"a\\\n b/ü.html";
        let bytes = [&b"\0\r\n\ndone\n"[..], &[255, 10]].concat();
        let made = git.commit_files(&[Write::shared(odd, bytes.clone()), Write::shared("x", "").executable()], "With an \u{fc}\nand a second line").await.unwrap();
        let held = git.held(&made).await.unwrap();
        let odd = held.iter().find(|held| held.path == odd).unwrap();
        assert_eq!((git.contents([odd]).await.unwrap().remove(&odd.object), odd.size, odd.mode.as_str()), (Some(bytes), 11, "100644"));
        assert_eq!(held.iter().find(|held| held.path == "x").unwrap().mode, "100755");
        assert_eq!(
            workspace.git(&["log", "-1", "--format=%B|%P|%cn"]).trim(),
            format!("With an ü\nand a second line\n|{}|Board workspace", workspace.git(&["rev-parse", "HEAD~"]).trim())
        );
        assert_eq!(git.commit("HEAD").await.unwrap(), Some(made));
        assert_eq!((git.commit("--all").await.unwrap(), git.commit("nothing").await.unwrap()), (None, None));
        let failed = git.says(&["ls-tree", "nothing"]).await.unwrap_err();
        assert!(failed.message.starts_with("git ls-tree failed (exit 128): "), "{failed}");
    }
}
