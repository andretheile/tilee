//! The files of a tile's folder on their way out of a workspace: into the archive that a person takes along,
//! and to the connector at which a tile's script runs. The workspace chooses them by these rules, and whoever
//! gets them checks them by the same ones.

use std::collections::HashSet;

use icu_normalizer::ComposingNormalizerBorrowed;

use crate::hash::sha256;
use crate::names::TileName;
use crate::snapshot;
use crate::text::{code_points, is_hidden_in_name, units};

/// All files for an archive together have at most so many bytes.
pub const ARCHIVE_MAX_BYTES: u64 = 32 * 1024 * 1024;
/// All files for a connector together have at most so many bytes.
pub const CONNECTOR_MAX_BYTES: u64 = 5 * 1024 * 1024;

struct Limits {
    files: usize,
    file_bytes: u64,
    bytes: u64,
}

const ARCHIVE: Limits = Limits { files: 2000, file_bytes: 5 * 1024 * 1024, bytes: ARCHIVE_MAX_BYTES };
const CONNECTOR: Limits = Limits { files: 500, file_bytes: CONNECTOR_MAX_BYTES, bytes: CONNECTOR_MAX_BYTES };

/// Why a file does not go along.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Fault {
    /// It is not of a tile or a board, or its name is not taken; the text says which names are.
    #[error("{0}")]
    Name(&'static str),
    /// Another one has its name, perhaps in another case: a file system may take the two for one.
    #[error("there twice, perhaps in another case")]
    SameName,
    #[error("larger than one file may be")]
    TooLarge,
    #[error("more files than go along")]
    TooMany,
    #[error("more bytes than go along together")]
    TooMuch,
}

/// The files that go along, one after another.
pub struct Files {
    /// The tile whose files they are, when they go to a connector; their paths are inside its folder then.
    tile: Option<TileName>,
    limits: Limits,
    names: HashSet<String>,
    bytes: u64,
}

impl Files {
    /// For a person's archive: `board.json`, `theme.json`, the looks and every file in a tile's folder, by their paths in
    /// the workspace.
    pub fn for_archive() -> Self {
        Self::new(None, ARCHIVE)
    }

    /// For the connector at which `tile` runs: the files in its folder but the page, by their paths there.
    pub fn for_connector(tile: &TileName) -> Self {
        Self::new(Some(tile.clone()), CONNECTOR)
    }

    fn new(tile: Option<TileName>, limits: Limits) -> Self {
        Self { tile, limits, names: HashSet::new(), bytes: 0 }
    }

    /// Takes one more file with its size. One that is refused does not count, and the next may be taken.
    pub fn add(&mut self, path: &str, size: u64) -> Result<(), Fault> {
        match &self.tile {
            None => check_name(path),
            Some(_) if path == "index.html" => Err("index.html is the page, which does not run at a connector"),
            Some(tile) => check_name(&format!("widgets/{tile}/{path}")),
        }
        .map_err(Fault::Name)?;
        let name = ComposingNormalizerBorrowed::new_nfc().normalize(path).to_lowercase();
        if self.names.contains(&name) {
            return Err(Fault::SameName);
        }
        if size > self.limits.file_bytes {
            return Err(Fault::TooLarge);
        }
        if self.names.len() >= self.limits.files {
            return Err(Fault::TooMany);
        }
        if self.bytes + size > self.limits.bytes {
            return Err(Fault::TooMuch);
        }
        self.names.insert(name);
        self.bytes += size;
        Ok(())
    }
}

/// A path in the archive: a file of the board itself, or one in a tile's folder, in at most 10 folders there. Its
/// names are ones that every file system takes as they are, and that can be read as they are.
fn check_name(path: &str) -> Result<(), &'static str> {
    if !(1..=300).contains(&units(path)) {
        return Err("a path of 1 to 300 characters");
    }
    if matches!(snapshot::Path::read(path), Some(snapshot::Path::Board | snapshot::Path::Theme | snapshot::Path::Look(_))) {
        return Ok(());
    }
    let mut parts = path.split('/');
    let (Some("widgets"), Some(tile), Some(_)) = (parts.next(), parts.next(), parts.clone().next()) else {
        return Err("board.json, theme.json, looks/<name>.json or a file in widgets/<name>/");
    };
    if TileName::try_from(tile).is_err() {
        return Err("a tile’s folder named as a widget is");
    }
    if parts.clone().count() > 11 {
        return Err("at most 10 folders inside a tile’s folder");
    }
    for part in parts {
        if !(1..=100).contains(&code_points(part)) || part.contains(|c| is_hidden_in_name(c) || r#"\:*?"<>|"#.contains(c)) {
            return Err("letters, digits and the usual marks, without control characters or / \\ : * ? \" < > |");
        }
        if part.starts_with('.') {
            return Err("no name that starts with a dot");
        }
        if part.starts_with(' ') || part.ends_with([' ', '.']) {
            return Err("no name that starts or ends with a space or ends with a dot");
        }
    }
    Ok(())
}

/// The names in an archive that can be unpacked side by side on every system: Windows keeps some for its devices, and there
/// and on a Mac two are one that differ only in the case or the form of their letters.
#[derive(Default)]
pub struct Unpacked {
    files: HashSet<Vec<String>>,
    folders: HashSet<Vec<String>>,
}

/// Why a file cannot be unpacked with the others everywhere.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Clash {
    /// It, or a folder it is in, has the name of a device.
    Device,
    /// It, or a folder it is in, has the name of another one.
    SameName,
}

impl Unpacked {
    /// Takes one more file, by its path. One that is refused takes the name from nobody.
    pub fn add(&mut self, path: &str) -> Result<(), Clash> {
        if path.split('/').any(is_device) {
            return Err(Clash::Device);
        }
        let name: Vec<_> = path.split('/').map(folded).collect();
        let folders = || (1..name.len()).map(|depth| &name[..depth]);
        if self.files.contains(&name) || self.folders.contains(&name) || folders().any(|folder| self.files.contains(folder)) {
            return Err(Clash::SameName);
        }
        self.folders.extend(folders().map(<[String]>::to_vec));
        self.files.insert(name);
        Ok(())
    }
}

/// Whether Windows takes a file or a folder of this name for a device. It looks only at what is before the first dot, and not
/// at the spaces there at the end.
fn is_device(name: &str) -> bool {
    let name = name.split('.').next().unwrap_or_default().trim_end_matches(' ').to_ascii_lowercase();
    let port = || name.strip_prefix("com").or_else(|| name.strip_prefix("lpt"));
    matches!(&*name, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
        || port().is_some_and(|number| matches!(number, "¹" | "²" | "³") || matches!(number.as_bytes(), [b'0'..=b'9']))
}

/// A name as a file system has it for which case and form make no difference.
fn folded(name: &str) -> String {
    let form = ComposingNormalizerBorrowed::new_nfkc();
    form.normalize(&form.normalize(name).to_uppercase().to_lowercase()).into_owned()
}

/// A file for a connector.
#[derive(Clone, Copy, Debug)]
pub struct File<'a> {
    /// Inside the tile's folder.
    pub path: &'a str,
    pub executable: bool,
    pub bytes: &'a [u8],
}

/// What names a tile's files for a connector, in any order: the person says yes to files of this digest, and the
/// connector runs no others. `docs/test-vectors/tile-run.json` has an example.
pub fn digest(files: &[File]) -> String {
    let mut files = files.to_vec();
    // The digests that people said yes to were made in JavaScript's order.
    files.sort_by(|a, b| a.path.encode_utf16().cmp(b.path.encode_utf16()));
    let mut all = Vec::new();
    for File { path, executable, bytes } in files {
        all.extend_from_slice(format!("{path}\0{}\0{}\0", if executable { 'x' } else { '-' }, bytes.len()).as_bytes());
        all.extend_from_slice(bytes);
    }
    sha256(all)
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;
    use base64::prelude::BASE64_STANDARD;
    use serde::Deserialize;

    use super::*;

    #[test]
    fn an_archive_holds_files_with_plain_names() {
        let folders = |n: usize| format!("widgets/a/{}f", "d/".repeat(n));
        let taken = [
            "board.json".to_owned(),
            "theme.json".into(),
            "widgets/a/b".into(),
            "widgets/a/b/c/d.txt".into(),
            "widgets/a/Straße.md".into(),
            "widgets/a/日本.txt".into(),
            "widgets/a/emoji-😀.txt".into(),
            format!("widgets/a/{}", "😀".repeat(100)),
            folders(10),
            "widgets/a/b c d.txt".into(),
            "widgets/a/b-c_d~e@f+g.txt".into(),
        ];
        let mut files = Files::for_archive();
        for path in &taken {
            assert_eq!(files.add(path, 1), Ok(()), "{path}");
        }
        for path in [
            "",
            "page.json",
            "AGENTS.md",
            ".env",
            "widgets/a",
            "widgets/a/",
            "widgets/A/x",
            "widgets/a/.env",
            "widgets/a/b/.git/config",
            "widgets/a/..",
            "widgets/a/../b",
            "/widgets/a/b",
            "widgets//a/b",
            "widgets/a//b",
            "widgets/a/b\\c",
            "widgets/a/b:c",
            "widgets/a/b*",
            "widgets/a/b?",
            "widgets/a/\"b\"",
            "widgets/a/<b>",
            "widgets/a/b|c",
            "widgets/a/ b",
            "widgets/a/b ",
            "widgets/a/b.",
            "widgets/a/b\0c",
            "widgets/a/b\u{7f}",
            "widgets/a/\u{202e}b",
            "widgets/a/b\u{200b}c",
            "widgets/a/b\u{feff}",
        ] {
            assert!(matches!(Files::for_archive().add(path, 1), Err(Fault::Name(_))), "{path:?}");
        }
        for path in [format!("widgets/a/{}", "x".repeat(101)), folders(11), format!("widgets/a/{}z", "y/".repeat(146))] {
            assert!(matches!(Files::for_archive().add(&path, 1), Err(Fault::Name(_))), "{path:?}");
        }
    }

    #[test]
    fn two_names_that_a_file_system_takes_for_one_do_not_both_go() {
        let mut files = Files::for_archive();
        assert_eq!(files.add("widgets/a/Ü.md", 1), Ok(()));
        assert_eq!(files.add("widgets/a/u\u{308}.MD", 1), Err(Fault::SameName));
        assert_eq!(files.add("widgets/b/ü.md", 1), Ok(()));
    }

    #[test]
    fn what_goes_along_is_bounded_and_what_is_refused_does_not_count() {
        let mut files = Files::for_archive();
        assert_eq!(files.add("widgets/a/large", 5 * 1024 * 1024 + 1), Err(Fault::TooLarge));
        for n in 0..6 {
            assert_eq!(files.add(&format!("widgets/a/{n}"), 5 * 1024 * 1024), Ok(()));
        }
        assert_eq!(files.add("widgets/a/large", 2 * 1024 * 1024 + 1), Err(Fault::TooMuch));
        assert_eq!(files.add("widgets/a/large", 2 * 1024 * 1024), Ok(()));
        for n in 7..2000 {
            assert_eq!(files.add(&format!("widgets/a/{n}"), 0), Ok(()));
        }
        assert_eq!(files.add("widgets/a/last", 0), Err(Fault::TooMany));
    }

    #[test]
    fn an_archive_has_no_two_names_that_are_one_where_it_is_unpacked() {
        let mut unpacked = Unpacked::default();
        let mut add = |path: &str| unpacked.add(&format!("widgets/x/{path}"));
        // Of two that are one, the first has the name; those with a space or a dot before the ending are names to Windows too.
        for path in ["aσ.txt", "file.js", "Notes", "Dir/a.md", "dir/b.md", "console.txt", "com10", "com", "Straße.md", "console .txt", "lptx"] {
            assert_eq!(add(path), Ok(()), "{path}");
        }
        for path in ["aς.txt", "ﬁle.js", "FILE.JS", "notes/a.md", "dir", "STRASSE.md"] {
            assert_eq!(add(path), Err(Clash::SameName), "{path}");
        }
        for path in ["CON", "nul.js", "AUX.txt", "COM1", "lpt¹.md", "Prn/inner.txt", "con .txt", "NUL .js", "aux  .md", "com3. .txt", "conin$", "a/CONOUT$.log"] {
            assert_eq!(add(path), Err(Clash::Device), "{path}");
        }
        assert_eq!(unpacked.add("widgets/con/index.html"), Err(Clash::Device));
        // What was refused has taken no name.
        assert_eq!(unpacked.add("widgets/con2/index.html"), Ok(()));
        assert_eq!(unpacked.add("board.json"), Ok(()));
    }

    #[test]
    fn a_connector_gets_all_but_the_page() {
        let mut files = Files::for_connector(&"plug".try_into().unwrap());
        assert_eq!(files.add("widget.json", 1), Ok(()));
        assert_eq!(files.add("lib/plug.py", 1), Ok(()));
        for path in ["index.html", ".env", "../x", "/x"] {
            assert!(matches!(files.add(path, 1), Err(Fault::Name(_))), "{path}");
        }
        assert_eq!(files.add("rest", CONNECTOR_MAX_BYTES - 1), Err(Fault::TooMuch));
        for n in 2..500 {
            assert_eq!(files.add(&format!("f{n}"), 0), Ok(()));
        }
        assert_eq!(files.add("last", 0), Err(Fault::TooMany));
    }

    #[test]
    fn the_digest_is_the_one_of_the_test_vector() {
        #[derive(Deserialize)]
        struct Vector {
            files: Vec<Listed>,
            digest: String,
        }
        #[derive(Deserialize)]
        struct Listed {
            path: String,
            exec: bool,
            content: String,
        }
        let vector: Vector = serde_json::from_str(include_str!("../../../docs/test-vectors/tile-run.json")).unwrap();
        let bytes: Vec<_> = vector.files.iter().map(|file| BASE64_STANDARD.decode(&file.content).unwrap()).collect();
        let files: Vec<_> = vector.files.iter().zip(&bytes).map(|(file, bytes)| File { path: &file.path, executable: file.exec, bytes }).collect();
        assert_eq!(digest(&files), vector.digest);
    }
}
