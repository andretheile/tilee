//! `server.log` in the server's folder: what the programs said that were started here, for when something went wrong.

use std::fs::{File, OpenOptions};
use std::io::{Read as _, Seek as _, SeekFrom, Write as _};
use std::path::PathBuf;
use std::process::Stdio;

use tilee_clock::Clock;

use crate::program::{Failed, Program};

/// Of the last few runs, no more.
const MAX: u64 = 1_000_000;

pub struct Log(PathBuf);

impl Log {
    /// One that grew too long is put aside.
    pub fn new(file: PathBuf) -> Self {
        if file.metadata().is_ok_and(|log| log.len() > MAX) {
            _ = std::fs::rename(&file, file.with_extension("log.1"));
        }
        Self(file)
    }

    /// Its end, where the next program writes. Nothing is kept where it cannot be opened.
    fn end(&self) -> Option<File> {
        OpenOptions::new().append(true).create(true).open(&self.0).ok()
    }

    pub fn says(&self, line: &str) {
        _ = self.end().map(|mut end| writeln!(end, "{line}"));
    }

    /// Something begins. What follows in the log is of that, from the place that this gives back.
    pub fn begins(&self, what: &str) -> u64 {
        let now = Clock::new().now();
        self.says(&format!("\n== {now}: {what}"));
        self.0.metadata().map(|log| log.len()).unwrap_or_default()
    }

    /// What was written since then, its last lines.
    pub fn since(&self, place: u64) -> String {
        let mut said = vec![];
        if let Ok(mut log) = File::open(&self.0) {
            _ = log.seek(SeekFrom::Start(place)).and_then(|_| log.read_to_end(&mut said));
        }
        let said = String::from_utf8_lossy(&said);
        let lines: Vec<&str> = said.trim_end().lines().collect();
        lines[lines.len().saturating_sub(12)..].join("\n")
    }

    fn takes(&self) -> Stdio {
        self.end().map_or_else(Stdio::null, Stdio::from)
    }

    /// Runs this, with all that it says kept here.
    pub async fn runs(&self, program: Program) -> Result<(), Failed> {
        program.writes(self.takes(), self.takes()).ends().await
    }

    /// What this says, with what it complains of kept here.
    pub async fn hears(&self, program: Program) -> Result<String, Failed> {
        program.complains(self.takes()).says().await
    }
}
