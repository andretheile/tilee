//! The tools and manuals of the image, in the repository.
//!
//! What the agents work by lies in the person's repository: `bin/board`, the instructions, the manuals, the examples. So
//! a new image does not have to reach a workspace that was made before it. Every start brings each of these files up to
//! date that nobody changed since it was brought, and leaves alone what somebody changed.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::{fs, io};

use serde::{Deserialize, Serialize};
use tilee_disk::sha256;
use tilee_log::Log;
use tilee_workspace::refusal::{About as _, Result};
use tilee_workspace::repo::Read;

use super::files::{Files, Write};
use crate::own_file::VersionOne;

/// The files of the template that a new board starts with, and that are the person's from then on. All others are tooling.
const START: [&str; 3] = [super::IGNORED, "board.json", "theme.json"];
const RECORD: &str = ".board/tooling.json";

/// Which content the runner brought last of each file.
#[derive(Default, Serialize, Deserialize)]
struct Record {
    version: VersionOne,
    files: BTreeMap<String, String>,
}

/// What a new board starts with.
pub async fn start_of(template: &Path) -> Result<Vec<Write>> {
    let files = template_of(template).await?;
    Ok(files.into_iter().filter(|file| START.contains(&file.path.as_str())).collect())
}

/// Brings the tooling up to date, and gives what it wrote.
pub async fn bring(files: &Files, template: &Path, log: &Log) -> Result<Vec<Write>> {
    let mut wanted = template_of(template).await?;
    wanted.retain(|file| !START.contains(&file.path.as_str()));
    // Without it, whatever is not as in the image counts as changed by somebody.
    let mut record: Record = files.read(RECORD).await.ok().flatten().and_then(|record| serde_json::from_slice(&record).ok()).unwrap_or_default();
    let found = files.read_all(wanted.iter().map(|file| file.path.as_str())).await?;
    let mut brought = Vec::new();
    for (file, found) in wanted.into_iter().zip(found) {
        let hash = sha256(&file.data);
        let keep = match found {
            Ok(Read::Missing) => None,
            Ok(Read::File { data, mode, .. }) if data.0 == file.data => {
                record.files.insert(file.path.clone(), hash.clone());
                if mode & 0o111 == file.mode & 0o111 {
                    continue;
                }
                None
            }
            Ok(Read::File { data, .. }) if record.files.get(&file.path) == Some(&sha256(&data.0)) => None,
            Ok(Read::File { .. }) => Some("changed since it was written; delete it and restart the workspace to get the current version".to_owned()),
            Ok(_) => Some("not a regular file".to_owned()),
            Err(refusal) => Some(format!("not readable ({refusal})")),
        };
        if let Some(reason) = keep {
            log.warn("tooling.kept", &[("path", &file.path), ("reason", &reason)]);
            continue;
        }
        record.files.insert(file.path.clone(), hash);
        brought.push(file);
    }
    files.write(&brought).await?;
    let record = serde_json::to_string_pretty(&record).unwrap_or_default();
    files.write(&[Write::shared(RECORD, format!("{record}\n"))]).await?;
    Ok(brought)
}

/// All files of the template, which the image brings and nobody in the workspace can change.
async fn template_of(template: &Path) -> Result<Vec<Write>> {
    let folder = template.to_owned();
    let read = tokio::task::spawn_blocking(move || {
        let mut files = Vec::new();
        read_below(&folder, &PathBuf::new(), &mut files).map(|()| files)
    });
    read.await.map_err(io::Error::from).flatten().about(format_args!("the workspace template at {}", template.display()))
}

fn read_below(template: &Path, below: &Path, files: &mut Vec<Write>) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt as _;
    for entry in fs::read_dir(template.join(below))? {
        let entry = entry?;
        let path = below.join(entry.file_name());
        let about = entry.metadata()?;
        if about.is_dir() {
            read_below(template, &path, files)?;
        } else if about.is_file() {
            let file = Write::shared(path.to_string_lossy(), fs::read(entry.path())?);
            files.push(if about.permissions().mode() & 0o100 == 0 { file } else { file.executable() });
        }
    }
    Ok(())
}
