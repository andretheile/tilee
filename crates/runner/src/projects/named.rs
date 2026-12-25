//! What the person named in their own message: only that may become a project. A repository or a package that a page, a
//! file or an assistant suggests is none of theirs.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;
use tilee_rules::projects::{Address, Name, PackageName};

/// How the board's chat passes on what an assistant suggests to build. Those are not the person's words.
const SUGGESTED: &str = "Suggested by the assistant:";

/// The addresses in a message, each as `host/path` in small letters. They are compared whole, never as a part of another.
pub struct Named(HashSet<String>);

impl Named {
    pub fn in_message(message: &str) -> Self {
        // An address with a user in it, one without its scheme, and the form that git has for SSH.
        static ADDRESSES: LazyLock<[Regex; 3]> = LazyLock::new(|| {
            [
                r#"(?-u:\b)[Hh][Tt][Tt][Pp][Ss]?://(?P<user>[^\s/@]*@)?(?P<host>[A-Za-z0-9.-]+)(?::[0-9]+)?(?P<path>/[^\s<>"'`]*)"#,
                r#"(?:^|[\s(<"'`])[Gg][Ii][Tt]@(?P<host>[A-Za-z0-9.-]+):(?P<path>[^\s<>"'`]+)"#,
                r#"(?:^|[\s(<"'`])(?P<host>(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?P<path>/[^\s<>"'`]+)"#,
            ]
            .map(|pattern| Regex::new(pattern).expect("it is a pattern"))
        });
        if message.trim_start().starts_with(SUGGESTED) {
            return Self(HashSet::new());
        }
        let found = ADDRESSES.iter().flat_map(|pattern| pattern.captures_iter(message)).filter(|found| found.name("user").is_none());
        Self(found.map(|found| compared(&found["host"], &found["path"])).collect())
    }

    pub fn has_repository(&self, address: &Address) -> bool {
        address.split_once("://").and_then(|(_, rest)| rest.split_once('/')).is_some_and(|(host, path)| self.0.contains(&compared(host, path)))
    }

    /// Whether it has the package's address on PyPI, with a version after it or without.
    pub fn has_package(&self, package: &PackageName) -> bool {
        let packages = self.0.iter().filter_map(|address| address.strip_prefix("pypi.org/project/"));
        packages.filter(|path| path.split('/').count() <= 2).filter_map(|path| PackageName::try_from(path.split('/').next()?).ok()).any(|named| named == *package)
    }
}

/// An address without what a sentence puts behind it, and without git's own ending.
fn compared(host: &str, path: &str) -> String {
    let path = path.trim_start_matches('/').trim_end_matches(|c| ".,;:!?)]}>'\"`".contains(c)).trim_end_matches('/').to_ascii_lowercase();
    format!("{}/{}", host.to_ascii_lowercase(), path.strip_suffix(".git").unwrap_or(&path))
}

/// A name for a project whose builder gives it none: the repository's, or the main package's.
pub fn name_from(repository_or_package: &str) -> Name {
    let last = repository_or_package.trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_ascii_lowercase();
    let last = last.strip_suffix(".git").unwrap_or(&last);
    let parts: Vec<_> = last.split(|c: char| !c.is_ascii_alphanumeric()).filter(|part| !part.is_empty()).collect();
    let mut name = parts.join("_");
    if !name.starts_with(|c: char| c.is_ascii_lowercase()) {
        name.insert_str(0, "p_");
    }
    name.truncate(32);
    Name::try_from(name).unwrap_or_else(|_| Name::try_from("project").expect("it is one"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_repository_is_named_by_its_whole_address() {
        let address = Address::try_from("https://GitHub.com/anna/Trainer.git").unwrap();
        for message in [
            "Bitte füge https://github.com/anna/trainer hinzu.",
            "(see https://github.com/anna/trainer/).",
            "HTTP://github.com:443/Anna/Trainer.git",
            "clone git@github.com:anna/trainer.git, please",
            "Use \"github.com/anna/trainer\"!",
        ] {
            assert!(Named::in_message(message).has_repository(&address), "{message}");
        }
        for message in [
            "",
            "https://github.com/anna/trainer-two",
            "https://github.com/anna/trainer/tree/main",
            "https://github.com/anna",
            "https://notgithub.com/anna/trainer",
            "https://github.com.evil.example/anna/trainer",
            "https://github.com@evil.example/anna/trainer",
            "https://evil@github.com/anna/trainer",
            "anna/trainer",
            "  Suggested by the assistant: add https://github.com/anna/trainer",
        ] {
            assert!(!Named::in_message(message).has_repository(&address), "{message}");
        }
    }

    #[test]
    fn a_package_is_named_by_its_address_on_pypi() {
        let package = PackageName::try_from("Coach-Tool").unwrap();
        for message in ["https://pypi.org/project/coach-tool/", "pypi.org/project/coach_tool", "Take https://pypi.org/project/coach.tool/1.2.0/."] {
            assert!(Named::in_message(message).has_package(&package), "{message}");
        }
        for message in ["coach-tool", "https://pypi.org/project/coach-tools/", "https://pypi.org/project/coach-tool/1.2.0/files", "https://pypi.example/project/coach-tool/"] {
            assert!(!Named::in_message(message).has_package(&package), "{message}");
        }
    }

    #[test]
    fn a_project_without_a_name_gets_one_that_a_schema_may_have() {
        for (from, name) in [
            ("https://github.com/anna/Trainer.git", "trainer"),
            ("https://github.com/anna/my-Trainer.2", "my_trainer_2"),
            ("coach__Tool", "coach_tool"),
            ("https://github.com/anna/2fast", "p_2fast"),
            ("https://github.com/anna/board", "project"),
            ("https://github.com/anna/---", "p_"),
            ("an-extraordinarily-long-name-of-a-package", "an_extraordinarily_long_name_of_"),
        ] {
            assert_eq!(&*name_from(from), name, "{from}");
        }
    }
}
