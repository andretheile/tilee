//! What sending a proposal changes in the gallery: the folder of the tile, and that of its project when the gallery does
//! not have that as the tile needs it. The gallery's main branch says so, as it is at that moment.
//!
//! What the commit and the pull request say is made of what the hub knows to be harmless, and never of anything that the
//! person typed. In the pull request each value is code, so that nothing in it is read as Markdown or names anybody.

use tilee_check::gallery::{Card, LICENCE, Project};
use tilee_check::{Problem, Reason};
use tilee_net::{Change, Folder, Main, RepositoryFailure};
use tilee_rules::json::{parse, whole};
use tilee_rules::names::TileName;
use tilee_rules::say;
use tilee_rules::taken::{File, MANIFEST, PLAYBOOK, Script};

use super::folder::{Kind, is_same, project_path, tile_path};
use super::stored::{AboutProject, Failure, Files, Proposal};

/// So many tiles are looked at for who else runs a project: as many as a gallery has.
const TILES_MOST: usize = 500;

/// Why a proposal does not get to the gallery.
pub enum NotSent {
    /// Another try may do it.
    Failed(RepositoryFailure),
    /// It is not as it has to be.
    Refused(Box<Problem>),
}

/// What is changed, and what of it is there already.
pub struct Changes<'a> {
    proposal: &'a Proposal,
    files: &'a Files,
    /// The version that the gallery has of the idea.
    pub replaces: Option<u32>,
    project: Option<(&'a AboutProject, There)>,
}

/// What the gallery has of the project that a tile runs.
enum There {
    /// The project as the tile needs it.
    Same,
    Nothing,
    /// Another version, and these other tiles run it.
    Other(u32, Vec<String>),
}

impl From<RepositoryFailure> for NotSent {
    fn from(failure: RepositoryFailure) -> Self {
        Self::Failed(failure)
    }
}

/// The branch that the hub makes for a proposal, and for no other.
pub fn branch(Proposal { told, hash, .. }: &Proposal) -> String {
    format!("{}-{}-v{}-{}", told.of.as_str(), told.name, told.version, &hash[..12])
}

/// The version that the gallery has of something, whose file at this path says it.
async fn version_at(main: &Main<'_>, path: &str) -> Result<Option<u32>, RepositoryFailure> {
    Ok(main.file(path).await?.as_deref().and_then(version_in))
}

/// The version that the gallery has of a tile. One that it does not have is not named to it: nobody sent that yet.
pub(super) async fn version_of(main: &Main<'_>, tile: &str) -> Result<Option<u32>, RepositoryFailure> {
    let path = card_path(tile);
    if main.files().await?.contains(&path) { version_at(main, &path).await } else { Ok(None) }
}

/// Where the gallery has the card of a tile.
fn card_path(tile: &str) -> String {
    format!("{}/{}", tile_path(tile), Card::FILE)
}

/// The same, which has to be a lower one than this.
pub(super) async fn replaces(main: &Main<'_>, path: &str, version: u32) -> Result<Option<u32>, NotSent> {
    let there = version_at(main, path).await?;
    match there.filter(|there| *there >= version) {
        Some(there) => Err(has_version(Failure::VERSION, there)),
        None => Ok(there),
    }
}

/// The version that a file of the gallery says, if it says one.
fn version_in(text: &str) -> Option<u32> {
    whole(parse(text).ok()?.get("version")?)?.try_into().ok()
}

fn has_version(code: &'static str, version: u32) -> NotSent {
    NotSent::Failed(RepositoryFailure { code, status: None, detail: version.to_string() })
}

impl<'a> Changes<'a> {
    pub async fn of(proposal: &'a Proposal, files: &'a Files, main: &Main<'_>) -> Result<Self, NotSent> {
        let told = &proposal.told;
        let replaces = replaces(main, &card_path(&told.name), told.version).await?;
        let project = match &proposal.project {
            Some(project) => Some((project, There::of(project, &files.project, &told.name, main).await?)),
            None => None,
        };
        Ok(Self { proposal, files, replaces, project })
    }

    /// Proposes it to the gallery's maintainers, and gives the number of the pull request. `host` is where this hub is.
    pub async fn propose(&self, main: &Main<'_>, host: &str) -> Result<u32, RepositoryFailure> {
        fn folder(path: String, files: &[File]) -> Folder<'_> {
            Folder { path, files: files.iter().map(|file| (&*file.path, &*file.content)).collect() }
        }
        let mut folders = vec![folder(tile_path(&self.proposal.told.name), &self.files.files)];
        folders.extend(self.sent_project().map(|project| folder(project_path(&project.name), &self.files.project)));
        main.propose(&Change { branch: &branch(self.proposal), message: &self.message(host), text: &self.text(host), folders, files: Vec::new() }).await
    }

    /// The project that goes with the tile.
    fn sent_project(&self) -> Option<&AboutProject> {
        self.project.as_ref().filter(|(_, there)| !matches!(there, There::Same)).map(|(project, _)| *project)
    }

    fn message(&self, host: &str) -> String {
        let Proposal { told, handle, consent, hash, .. } = self.proposal;
        let project = self.sent_project().map(|AboutProject { name, to, .. }| format!(", {}: version {to}", project_path(name))).unwrap_or_default();
        format!(
            "{}: version {}{project}\n\nProposed by {handle} on {host}.\nLicence: {LICENCE}. Consent: version {consent}.\nFiles: sha256 {hash}\n",
            tile_path(&told.name),
            told.version
        )
    }

    fn text(&self, host: &str) -> String {
        let Proposal { told, handle, consent, hash, .. } = self.proposal;
        let tile = tile_path(&told.name);
        let replacing = self.replaces.map(|version| format!(", replacing version {version}")).unwrap_or_default();
        let mut lines =
            vec!["A tile proposed through a Tilee hub, sent by its administrator.".to_owned(), String::new(), format!("- Tile: `{tile}/`, version {}{replacing}", told.version)];
        if let Some(playbook) = self.files.files.iter().find(|file| file.path == PLAYBOOK) {
            let follows = "The assistant of everyone who takes the tile follows them: read them as instructions.";
            lines.push(format!("- It brings instructions for the assistant: `{tile}/{PLAYBOOK}`, {} bytes. {follows}", playbook.content.len()));
        }
        if let Some((AboutProject { name, to, .. }, there)) = &self.project {
            let project = project_path(name);
            lines.extend(match there {
                There::Same => vec![
                    format!("- Project: `{project}/`, as the gallery has it; unchanged"),
                    format!(
                        "- This tile's scripts and jobs run as the user of the project `{name}` in every workspace that has it, with its files and hosts: read them as code \
                         of that project, whoever proposes them."
                    ),
                ],
                There::Nothing => vec![format!("- Project: `{project}/`, new, version {to}")],
                There::Other(from, others) => {
                    let others: Vec<_> = others.iter().map(|other| format!("`{}/`", tile_path(other))).collect();
                    let shared = if others.is_empty() {
                        "- No other tile of the gallery names this project.".to_owned()
                    } else {
                        format!("- Other tiles of the gallery that name this project and get its new version: {}", others.join(", "))
                    };
                    vec![format!("- Project: `{project}/`, version {to}, replacing version {from}"), shared]
                }
            });
        }
        lines.extend([
            format!("- Licence: {LICENCE}"),
            format!("- Consent: version {consent} of the hub's consent text"),
            format!("- Files: SHA-256 `{hash}`"),
            format!("- Proposed by `{handle}` on `{host}`"),
            String::new(),
            format!("The card's texts and the name to be credited by are in `{tile}/{}`.", Card::FILE),
        ]);
        if let Some(AboutProject { name, .. }) = self.sent_project() {
            let project = project_path(name);
            lines.extend([
                String::new(),
                format!(
                    "This adds packages from PyPI at exact versions and hashes: what the project is for, its main package and the hosts it may reach are in \
                     `{project}/{}`, its lock in `{project}/{}`. The read-me says what a maintainer looks at before merging it (\"For maintainers\").",
                    Project::FILE,
                    Project::LOCK
                ),
            ]);
        }
        lines.push(String::new());
        lines.join("\n")
    }
}

impl There {
    /// `files` are those of the project that go with the tile of this name, if any do.
    async fn of(project: &AboutProject, files: &[File], tile: &str, main: &Main<'_>) -> Result<Self, NotSent> {
        let folder = project_path(&project.name);
        let about = main.file(&format!("{folder}/{}", Project::FILE)).await?;
        let lock = if about.is_some() { main.file(&format!("{folder}/{}", Project::LOCK)).await? } else { None };
        let files_there = [(Project::FILE, &about), (Project::LOCK, &lock)].into_iter().filter_map(|(name, text)| Some((name.to_owned(), text.clone()?.into_bytes())));
        let read = |files| Project::of_folder(&project.name, &files).ok().map(|(_, project)| project);
        let there = read(files_there.collect());
        if project.kind == Kind::There {
            if there.is_some_and(|there| is_same(&there, &project.lock_sha256, &project.hosts)) {
                return Ok(Self::Same);
            }
            // The gallery had the very project when the tile was proposed, and so no files of it came along.
            let sentence = say!("gallery.problem.project_gone", name = &*project.name);
            return Err(NotSent::Refused(Box::new(Problem { file: format!("{folder}/"), line: None, reason: Reason::Project, message: sentence.text, said: sentence.said })));
        }
        let ours = read(files.iter().map(|file| (file.path.clone(), file.content.clone().into_bytes())).collect());
        if there.zip(ours).is_some_and(|(there, ours)| is_same(&there, &ours.packages.lock().sha256(), &ours.about.hosts)) {
            return Ok(Self::Same);
        }
        let Some(about) = about else { return Ok(Self::Nothing) };
        let from = version_in(&about).unwrap_or(0);
        if from >= project.to {
            return Err(has_version("project_version", from));
        }
        Ok(Self::Other(from, others(main, &project.name, tile).await?))
    }
}

/// The other tiles of the gallery that run a project. Without a script a tile runs nothing.
async fn others(main: &Main<'_>, project: &str, but: &str) -> Result<Vec<String>, RepositoryFailure> {
    let files = main.files().await?;
    let tile = |path: &str| {
        let (tile, file) = path.strip_prefix("tiles/")?.split_once('/')?;
        (tile != but && Script::named(file).is_some()).then(|| TileName::try_from(tile).ok()).flatten()
    };
    let mut tiles: Vec<_> = files.iter().filter_map(|path| tile(path)).collect();
    tiles.sort();
    tiles.dedup();
    let mut others = Vec::new();
    for tile in tiles.into_iter().take(TILES_MOST) {
        let manifest = main.file(&format!("{}/{MANIFEST}", tile_path(&tile))).await?;
        if manifest.and_then(|text| parse(&text).ok()).is_some_and(|manifest| manifest["project"] == project) {
            others.push(tile.to_string());
        }
    }
    Ok(others)
}
