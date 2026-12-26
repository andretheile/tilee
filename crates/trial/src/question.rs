//! What a hub makes of a tile's or a board's files, asked without a hub: for the tests of what has to agree with it and is
//! not part of it, such as `bin/board` of the workspaces. `e2e/api/support/files.ts` asks. And what a workspace says about
//! its notes, for a page or a hub whose workspace is played (`e2e/support/fake-notes.ts`).

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io;
use std::path::Path;

use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_rules::board::Board;
use tilee_rules::clock;
use tilee_rules::manifest::Manifest;
use tilee_rules::notes::{Answer, Refusal, Refused};
use tilee_rules::playbook;
use tilee_rules::problems::Problems;
use tilee_rules::taken::{File, Tile};
use tilee_rules::theme::{Looks, Theme};
use tilee_rules::triggers::{Carried as _, NotesChange, NotesEntries, NotesList, NotesPage};
use tilee_workspace::memory::{Asked, Memory, OwnersNotes};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Question {
    /// How a `widget.json` is read.
    Manifest { file: String, text: String },
    /// How a `board.json` is read, on an account that has these tiles.
    Board { text: String, tiles: HashSet<String> },
    /// How a `theme.json` is read.
    Theme { text: String },
    /// What is wrong with a tile's playbook.
    Playbook { text: String },
    /// What an update of a tile with these files is told of it.
    Tile { files: Vec<File> },
    /// What the workspace with these files answers its owner's page on that day, and the files that it has then.
    Notes { files: BTreeMap<String, String>, is_working: bool, asked: Value, today: String },
}

/// Answers one question after another, those about notes as one workspace.
#[derive(Default)]
pub struct Answers(Option<(TempDir, OwnersNotes)>);

impl Answers {
    pub fn answer(&mut self, question: Question) -> io::Result<Value> {
        let mut problems = Problems::default();
        Ok(match question {
            Question::Manifest { file, text } => {
                let manifest = Manifest::read(&text, &file, &mut problems);
                json!({ "manifest": manifest, "problems": problems.list() })
            }
            Question::Board { text, tiles } => {
                Board::read(&text, |name| tiles.contains(name), &mut problems);
                json!({ "problems": problems.list() })
            }
            Question::Theme { text } => {
                Theme::read(&text, &Looks::default(), &mut problems);
                json!({ "problems": problems.list() })
            }
            Question::Playbook { text } => {
                let found = playbook::problems(&text).into_iter().map(|found| json!({ "line": found.line, "message": found.fault.to_string() }));
                json!({ "problems": found.collect::<Vec<_>>() })
            }
            Question::Tile { files } => json!(Tile::of_folder(files).facts()),
            Question::Notes { files, is_working, asked, today } => {
                let asked = of_notes(asked)?;
                let today = clock::day(&today).ok_or_else(|| io::Error::other("today is no day"))?;
                let (folder, notes) = match &mut self.0 {
                    Some(workspace) => workspace,
                    none => {
                        let folder = tempfile::tempdir()?;
                        let notes = OwnersNotes::of(Memory::of(folder.path().to_owned()));
                        none.insert((folder, notes))
                    }
                };
                let memory = folder.path().join("memory");
                if memory.exists() {
                    fs::remove_dir_all(&memory)?;
                }
                fs::create_dir(&memory)?;
                for (path, text) in files {
                    let file = folder.path().join(path);
                    file.parent().map_or(Ok(()), fs::create_dir_all)?;
                    fs::write(file, text)?;
                }
                let answer: Answer = if is_working && asked.is_a_change() {
                    Refused::from(Refusal::Working).into()
                } else {
                    notes.answer(asked, today).map_err(|refusal| io::Error::other(refusal.to_string()))?
                };
                let mut files = BTreeMap::new();
                read_all(folder.path(), &memory, &mut files)?;
                json!({ "answer": answer, "files": files })
            }
        })
    }
}

/// What the hub's trigger asks of the notes.
fn of_notes(trigger: Value) -> io::Result<Asked> {
    let kind = trigger["type"].as_str().unwrap_or_default().to_owned();
    Ok(match &*kind {
        NotesList::KIND => Asked::List(serde_json::from_value(trigger)?),
        NotesPage::KIND => Asked::Page(serde_json::from_value(trigger)?),
        NotesEntries::KIND => Asked::Entries(serde_json::from_value(trigger)?),
        NotesChange::KIND => Asked::Change(serde_json::from_value(trigger)?),
        _ => return Err(io::Error::other(format!("{kind:?} asks nothing of the notes"))),
    })
}

/// Every file below a folder, by its path from `root`.
fn read_all(root: &Path, folder: &Path, files: &mut BTreeMap<String, String>) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read_all(root, &path, files)?;
        } else if let Ok(name) = path.strip_prefix(root) {
            files.insert(name.to_string_lossy().into_owned(), fs::read_to_string(&path)?);
        }
    }
    Ok(())
}
