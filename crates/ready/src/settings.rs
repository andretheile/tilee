//! `.env`, as Docker Compose reads it. It is read, and never run.

use std::collections::BTreeMap;
use std::fs::{OpenOptions, read_to_string, rename};
use std::io::{Result, Write as _};
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::Path;

/// What stands there now.
pub struct Settings(BTreeMap<String, String>);

impl Settings {
    /// Those of `file`; none where there is no such file.
    pub fn read(file: &Path) -> Self {
        Self(std::fs::read_to_string(file).unwrap_or_default().lines().filter_map(assigned).collect())
    }

    /// The value of one, or nothing. What the environment says comes before the file.
    pub fn get(&self, name: &str) -> String {
        std::env::var(name).ok().or_else(|| self.0.get(name).cloned()).unwrap_or_default()
    }
}

/// Writes these into the file, each in place of the line that it has; one that is empty is taken out. Everything else there
/// stays as it is, as the operator may have written it.
pub fn write<'a>(file: &Path, values: impl IntoIterator<Item = (&'a str, String)>) -> Result<()> {
    let mut text = read_to_string(file)?;
    for (name, value) in values {
        text = text.lines().filter(|line| line.strip_prefix(name).is_none_or(|rest| !rest.starts_with('='))).map(|line| format!("{line}\n")).collect();
        if !value.is_empty() {
            text += &format!("{name}={value}\n");
        }
    }
    let new = file.with_extension("new");
    // Passwords may stand there.
    OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&new)?.write_all(text.as_bytes())?;
    rename(new, file)
}

/// What a line of the file gives to whom.
fn assigned(line: &str) -> Option<(String, String)> {
    let (name, value) = line.split_once('=')?;
    let name = name.trim();
    let name = name.strip_prefix("export").filter(|name| name.starts_with([' ', '\t'])).map_or(name, str::trim);
    let is_name = name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    is_name.then(|| (name.to_owned(), unquoted(value.trim()).to_owned()))
}

/// A value without its quotes, and without the comment behind it.
fn unquoted(value: &str) -> &str {
    let quoted = |quote| {
        let (inner, rest) = value.strip_prefix(quote)?.rsplit_once(quote)?;
        let rest = rest.trim_start();
        (rest.is_empty() || rest.starts_with('#')).then_some(inner)
    };
    quoted('"').or_else(|| quoted('\'')).unwrap_or_else(|| {
        let comment = value.match_indices('#').find(|(at, _)| value[..*at].ends_with([' ', '\t']));
        value[..comment.map_or(value.len(), |(at, _)| at)].trim_end()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_read_as_compose_reads_it() {
        for (line, value) in [
            ("A=2", "2"),
            ("A=", ""),
            ("A=x # comment", "x"),
            ("A=x#no comment", "x#no comment"),
            (r#"A="x y" # c"#, "x y"),
            (r#"A="x # y""#, "x # y"),
            ("A='x y'", "x y"),
            (r#"A="x" y"#, r#""x" y"#),
            ("export A=x", "x"),
            (" A = x ", "x"),
            ("A=b=c", "b=c"),
            ("A=$(touch /tmp/x)", "$(touch /tmp/x)"),
        ] {
            assert_eq!(assigned(line), Some(("A".to_owned(), value.to_owned())), "{line}");
        }
        for line in ["", "# A=x", "A", "1A=x", "exportA B=x", "A-B=x"] {
            assert_eq!(assigned(line), None, "{line}");
        }
    }

    #[test]
    fn of_several_lines_the_last_counts() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join(".env");
        std::fs::write(&file, "SET_IN_A_TEST=1\r\nSET_IN_A_TEST=2\r\n").unwrap();
        let settings = Settings::read(&file);
        assert_eq!((settings.get("SET_IN_A_TEST"), settings.get("NOT_SET_IN_A_TEST")), ("2".to_owned(), String::new()));
        assert_eq!(Settings::read(&folder.path().join("none")).get("SET_IN_A_TEST"), "");
    }

    #[test]
    fn what_is_written_takes_the_place_of_what_was_there_and_nothing_elses() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join(".env");
        std::fs::write(&file, "# Ours\nA=1\nAB=2\n A=3\nA=4").unwrap();
        write(&file, [("A", "5".to_owned()), ("C", "6".to_owned())]).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "# Ours\nAB=2\n A=3\nA=5\nC=6\n");
        write(&file, [("C", String::new()), ("D", String::new())]).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "# Ours\nAB=2\n A=3\nA=5\n");
    }
}
