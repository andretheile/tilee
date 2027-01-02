//! What the tiles say of their scripts, as their files are in the folder now.

use std::collections::BTreeSet;

use serde_json::{Map, Value};
use tilee_rules::intake::Intake;
use tilee_rules::manifest::{self, Acting, ActionFailed, ActionFailure, Agreed, LongScript, Refreshing, Script, uses_database, windows_over_limit};
use tilee_rules::names::TileName;
use tilee_rules::secrets::SecretName;
use tilee_rules::snapshot::FILE_MAX_BYTES;
use tilee_rules::text::first_units;
use tilee_workspace::find::Found;
use tilee_workspace::refusal::Result;

use super::schedule::Declared;
use crate::repo::{Place, Repository};

#[derive(Default)]
pub struct Tiles {
    /// The refresh script of every tile that has one.
    pub scripts: Declared,
    /// Those whose file cannot be read right now.
    pub unreadable: Vec<TileName>,
    /// Whether any needs the database, for whatever.
    pub use_database: bool,
}

pub async fn tiles(repository: &Repository) -> Result<Tiles> {
    let found = repository.find(Place::Folder, &["widgets/*/widget.json"]).await?;
    let Tiles { scripts: mut declared, mut unreadable, mut use_database } = Tiles::default();
    for (tile, manifest) in manifests(repository, &found).await? {
        let Some(manifest) = manifest else {
            unreadable.push(tile);
            continue;
        };
        use_database |= uses_database(&manifest);
        if let Some(script) = Refreshing::of(&manifest, &repository.tile(&tile)) {
            declared.insert(tile, script);
        }
    }

    let programs = declared.values().flatten().filter_map(|script| path(repository, &script.script)).collect::<Vec<_>>();
    let programs = repository.find(Place::Folder, &programs.iter().map(String::as_str).collect::<Vec<_>>()).await?;
    for script in declared.values_mut() {
        if let Some(why) = script.as_ref().ok().and_then(|script| not_among(repository, "refresh", &script.script, &programs)) {
            *script = Err(why);
        }
    }

    let windows = declared.iter().filter_map(|(tile, script)| Some((&**tile, script.as_ref().ok()?.window.as_ref()?)));
    let over: Vec<TileName> = windows_over_limit(windows).into_iter().filter_map(|(tile, _)| tile.try_into().ok()).collect();
    for tile in &over {
        if let Some(Ok(script)) = declared.get_mut(tile) {
            script.window = None;
        }
    }
    Ok(Tiles { scripts: declared, unreadable, use_database })
}

/// The secrets that any script of a tile asks for.
pub async fn secrets(repository: &Repository) -> Result<BTreeSet<SecretName>> {
    let found = repository.find(Place::Folder, &["widgets/*/widget.json"]).await?;
    let manifests = manifests(repository, &found).await?;
    Ok(manifests.iter().filter_map(|(_, manifest)| manifest.as_ref()).flat_map(manifest::secrets).collect())
}

/// The script that connects a tile to a service, or why it cannot be run.
pub async fn connecting(repository: &Repository, tile: &TileName) -> Result<Script, String> {
    let script = Script::connecting(&manifest_of(repository, tile).await?, &repository.tile(tile));
    let script = script.ok_or_else(|| format!("Widget \"{tile}\" has no connect script."))?;
    startable(repository, tile, "connect", script, |script| script).await
}

/// The script of a tile's job, or why it cannot be run.
pub async fn job(repository: &Repository, tile: &TileName, name: &str) -> Result<LongScript, String> {
    let job = LongScript::of(&manifest_of(repository, tile).await?, name, &repository.tile(tile));
    let job = job.ok_or_else(|| format!("Widget \"{tile}\" has no job \"{}\".", first_units(name, 40)))?;
    startable(repository, tile, &format!("job {name}"), job, |job| &job.script).await
}

/// The script that does an action of a tile, or why it is not to be run.
pub async fn acting(repository: &Repository, tile: &TileName, name: &str, agreed: &Agreed) -> Result<Acting, ActionFailed> {
    let wrong = |why: String| ActionFailure::NotStartable.with(why);
    let acting = Acting::of(&manifest_of(repository, tile).await.map_err(wrong)?, name, agreed, &repository.tile(tile));
    let acting = acting.ok_or_else(|| wrong(format!("Widget \"{tile}\" has no action \"{}\".", first_units(name, 40))))?;
    let acting = acting.map_err(|why| why.code.with(of_tile(tile, &why.message)))?;
    startable(repository, tile, "action", Ok(acting), |acting| &acting.script).await.map_err(wrong)
}

/// The script with which a tile reads a file, and which files that are; or why it cannot be run.
pub async fn reading(repository: &Repository, tile: &TileName) -> Result<(Script, Intake), String> {
    let reads = Script::reading(&manifest_of(repository, tile).await?, &repository.tile(tile));
    let reads = reads.ok_or_else(|| format!("Widget \"{tile}\" has no script that reads a file (\"intake\" in its widget.json)."))?;
    startable(repository, tile, "intake", reads, |(script, _)| script).await
}

async fn manifest_of(repository: &Repository, tile: &TileName) -> Result<Map<String, Value>, String> {
    let file = format!("widgets/{tile}/widget.json");
    let unreadable = || format!("{file} cannot be read right now.");
    let found = repository.find(Place::Folder, &[&file]).await.map_err(|_| unreadable())?;
    let manifest = manifests(repository, &found).await.map_err(|_| unreadable())?.pop();
    manifest.ok_or_else(|| format!("There is no widget \"{tile}\" in this workspace."))?.1.ok_or_else(unreadable)
}

/// What a tile says, if its script can be started.
async fn startable<T>(repository: &Repository, tile: &TileName, what: &str, says: Result<T, String>, script: impl Fn(&T) -> &Script) -> Result<T, String> {
    let says = says.map_err(|why| of_tile(tile, &why))?;
    let programs = path(repository, script(&says)).unwrap_or_default();
    let programs = repository.find(Place::Folder, &[&programs]).await.map_err(|why| of_tile(tile, &why.to_string()))?;
    not_among(repository, what, script(&says), &programs).map_or(Ok(says), |why| Err(of_tile(tile, &why)))
}

fn of_tile(tile: &TileName, why: &str) -> String {
    format!("Widget \"{tile}\": {why}")
}

/// The `widget.json` of each of these tiles; nothing for one that cannot be read, as when somebody writes it just now.
async fn manifests(repository: &Repository, found: &[Found]) -> Result<Vec<(TileName, Option<Map<String, Value>>)>> {
    let mut read = repository.read(Place::Folder, found, FILE_MAX_BYTES as u64).await?;
    let manifests = found.iter().filter_map(|file| {
        let tile = file.path.split('/').nth(1)?.try_into().ok()?;
        Some((tile, read.remove(&file.path).and_then(|bytes| serde_json::from_slice(&bytes).ok())))
    });
    Ok(manifests.collect())
}

/// Where the program of a script is in the repository.
fn path(repository: &Repository, script: &Script) -> Option<String> {
    script.program.strip_prefix(repository.folder()).ok()?.to_str().map(str::to_owned)
}

/// Why a script cannot be started whose program was looked for in the repository.
fn not_among(repository: &Repository, what: &str, script: &Script, found: &[Found]) -> Option<String> {
    let path = path(repository, script)?;
    let program = found.iter().find(|file| file.path == path);
    not_startable(what, script, program.map(|file| Program { is_file: file.is_file(), is_executable: file.executable }))
}

/// What is there where a script has its program.
pub struct Program {
    pub is_file: bool,
    pub is_executable: bool,
}

/// Why a script cannot be started, as far as its program tells.
pub fn not_startable(what: &str, script: &Script, program: Option<Program>) -> Option<String> {
    let named = script.command.split_whitespace().next().unwrap_or_default();
    let why = match program {
        None => "does not exist",
        Some(Program { is_file: false, .. }) => "is not a file",
        Some(Program { is_executable: false, .. }) => "is not executable (chmod +x)",
        Some(_) => return None,
    };
    Some(format!("{what} script {named} {why}"))
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use super::*;
    use crate::repo::tests::Workspace;

    #[tokio::test]
    async fn a_script_that_cannot_be_started_is_said_at_once() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let tile = |name: &str, manifest: &str| workspace.write(&format!("widgets/{name}/widget.json"), manifest);
        let refresh = |name: &str, more: &str| {
            tile(name, &format!(r#"{{ "version": 1, "title": "A", "refresh": {{ "command": "./a.sh now", "every": "1h"{more} }}, "connect": {{ "command": "./a.sh" }} }}"#))
        };
        for name in ["good", "gone", "folder", "plain", "link"] {
            refresh(name, "");
        }
        for name in ["good", "plain"] {
            workspace.write(&format!("widgets/{name}/a.sh"), "#!/bin/sh\n");
        }
        std::fs::set_permissions(workspace.path("widgets/good/a.sh"), std::fs::Permissions::from_mode(0o775)).unwrap();
        workspace.write("widgets/folder/a.sh/x", "");
        symlink("../good/a.sh", workspace.path("widgets/link/a.sh")).unwrap();
        tile("half", "{ \"version\": 1,");
        tile("none", r#"{ "version": 1, "title": "A" }"#);
        let Tiles { scripts: declared, unreadable, .. } = tiles(&workspace.repository).await.unwrap();
        assert_eq!(unreadable, ["half".try_into().unwrap()]);
        let said: Vec<_> = declared.iter().map(|(tile, script)| (&**tile, script.as_ref().map(|script| script.script.args.join(" ")).map_err(String::as_str))).collect();
        let wrong = |why| Err::<String, _>(why);
        assert_eq!(
            said,
            [
                ("folder", wrong("refresh script ./a.sh is not a file")),
                ("gone", wrong("refresh script ./a.sh does not exist")),
                ("good", Ok("now".into())),
                ("link", wrong("refresh script ./a.sh is not a file")),
                ("plain", wrong("refresh script ./a.sh is not executable (chmod +x)")),
            ]
        );

        let connects = async |tile: &str| connecting(&workspace.repository, &tile.try_into().unwrap()).await.map(|script| script.command);
        assert_eq!(connects("good").await.as_deref(), Ok("./a.sh"));
        for (tile, why) in [
            ("gone", "Widget \"gone\": connect script ./a.sh does not exist"),
            ("none", "Widget \"none\" has no connect script."),
            ("half", "widgets/half/widget.json cannot be read right now."),
            ("never", "There is no widget \"never\" in this workspace."),
        ] {
            assert_eq!(connects(tile).await.unwrap_err(), why);
        }

        // Together the windows would cover more than eight hours: the last of them is not used.
        for (name, from, until) in [("good", "01:00", "07:00"), ("plain", "10:00", "15:00")] {
            refresh(name, &format!(r#", "window": {{ "from": "{from}", "until": "{until}", "every": "5m" }}"#));
        }
        std::fs::set_permissions(workspace.path("widgets/plain/a.sh"), std::fs::Permissions::from_mode(0o775)).unwrap();
        let declared = tiles(&workspace.repository).await.unwrap().scripts;
        let has_window = |tile: &str| declared[&TileName::try_from(tile).unwrap()].as_ref().unwrap().window.is_some();
        assert_eq!((has_window("good"), has_window("plain")), (true, false));
    }
}
