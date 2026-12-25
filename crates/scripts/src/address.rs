//! Which addresses at the code hosts are a script that the hub fetches and serves.

use std::sync::Arc;

use tilee_document::CodeHost;
use tilee_rules::text;

/// Why the hub does not serve an address at one of the hosts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// It names no exact version.
    Version,
    /// It is no script.
    Kind,
    /// The host has no such address, or it is too long.
    Form,
    /// It goes on with a query or a fragment.
    Query,
    /// The page puts it together while it runs (`${…}` in its path).
    Built,
}

const NPM: &str = "/npm/";
const GITHUB: &str = "/gh/";
const CDNJS: &str = "/ajax/libs/";

/// The longest path that is looked at.
pub(crate) const PATH_MOST: usize = 512;
/// How many parts the path of a file has within its package.
const PARTS: usize = 16;
/// What jsDelivr gives as a module, after a package's version or a file's name.
const AS_MODULE: &str = "/+esm";

/// The path of a script that the hub fetches and serves: a file of one exact version of a package, in one of
/// the forms that the hosts document.
///
/// - jsDelivr from npm: `/npm/<package>@<version>` (the package's default file), `/npm/<package>@<version>/+esm`
///   (the package as a module), `/npm/<package>@<version>/<file>`, and that file as a module (`…/+esm`)
/// - jsDelivr from GitHub: `/gh/<user>/<repository>@<version or full commit>/<file>`
/// - cdnjs: `/ajax/libs/<library>/<version>/<file>`, where every version is one release and `latest` is none
///
/// A file ends in `.js`, `.mjs` or `.cjs`. So a folder (whose listing is a page), a range of versions, a branch,
/// `/combine/`, a style sheet, a font, a source map and anything with a query are none of them, and no part of
/// such a path is empty, is `.` or `..`, or has an escape (`%`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScriptPath {
    host: CodeHost,
    path: Arc<str>,
}

impl ScriptPath {
    /// Reads a path from its first `/`.
    pub fn read(path: &str) -> Result<Self, Fault> {
        if text::units(path) > PATH_MOST {
            return Err(Fault::Form);
        }
        let host = if let Some(rest) = path.strip_prefix(NPM) {
            npm(rest).map(|()| CodeHost::Jsdelivr)
        } else if let Some(rest) = path.strip_prefix(GITHUB) {
            github(rest).map(|()| CodeHost::Jsdelivr)
        } else if let Some(rest) = path.strip_prefix(CDNJS) {
            cdnjs(rest).map(|()| CodeHost::Cdnjs)
        } else {
            Err(Fault::Form)
        }?;
        Ok(Self { host, path: path.into() })
    }

    pub fn host(&self) -> CodeHost {
        self.host
    }

    pub fn path(&self) -> &Arc<str> {
        &self.path
    }

    /// Where it is at its host.
    pub fn address(&self) -> String {
        format!("https://{}{}", self.host.name(), self.path)
    }
}

/// `<package>@<version>`, and maybe a file or the package as a module.
fn npm(path: &str) -> Result<(), Fault> {
    let (scope, rest) = match path.strip_prefix('@') {
        Some(scoped) => scoped.split_once('/').map(|(scope, rest)| (Some(scope), rest)).ok_or(Fault::Form)?,
        None => (None, path),
    };
    let (name, version, file) = versioned(rest)?;
    if scope.is_some_and(|scope| scope.is_empty() || scope.contains('@')) {
        return Err(Fault::Form);
    }
    if !is_exact(version) {
        return Err(Fault::Version);
    }
    let named = [scope, Some(name)].into_iter().flatten().all(is_npm_name);
    let is_file = file.is_empty() || file == AS_MODULE || is_script(file.strip_suffix(AS_MODULE).unwrap_or(file));
    (named && is_file).then_some(()).ok_or(Fault::Kind)
}

/// `<user>/<repository>@<version or commit>/<file>`.
fn github(path: &str) -> Result<(), Fault> {
    let (user, rest) = path.split_once('/').filter(|(user, _)| !user.is_empty()).ok_or(Fault::Form)?;
    let (repository, version, file) = versioned(rest)?;
    if !is_exact(version) && !is_commit(version) {
        return Err(Fault::Version);
    }
    let named = is_word(user, 39, alphanumeric, |b| alphanumeric(b) || b == b'-')
        && is_word(repository, 100, |b| alphanumeric(b) || matches!(b, b'_' | b'-'), |b| alphanumeric(b) || matches!(b, b'.' | b'_' | b'-'));
    (named && is_script(file)).then_some(()).ok_or(Fault::Kind)
}

/// `<library>/<version>/<file>`.
fn cdnjs(path: &str) -> Result<(), Fault> {
    let (library, rest) = path.split_once('/').ok_or(Fault::Form)?;
    let (version, file) = until(rest, "/");
    if library.is_empty() || version.is_empty() {
        return Err(Fault::Form);
    }
    if version == "latest" || !version.bytes().any(|b| b.is_ascii_digit()) {
        return Err(Fault::Version);
    }
    let named = is_word(library, 100, alphanumeric, |b| alphanumeric(b) || matches!(b, b'.' | b'_' | b'-'))
        && is_word(version, 64, alphanumeric, |b| alphanumeric(b) || matches!(b, b'.' | b'_' | b'+' | b'-'));
    (named && is_script(file)).then_some(()).ok_or(Fault::Kind)
}

/// A name, the version after its `@` (empty where there is none) and what follows from the next `/`.
fn versioned(path: &str) -> Result<(&str, &str, &str), Fault> {
    let (name, rest) = until(path, "/@");
    if name.is_empty() {
        return Err(Fault::Form);
    }
    let (version, file) = until(rest, "/");
    Ok((name, version.strip_prefix('@').unwrap_or_default(), file))
}

/// A text up to one of `ends`, and the rest of it from there.
fn until<'a>(text: &'a str, ends: &str) -> (&'a str, &'a str) {
    text.split_at(text.find(|c| ends.contains(c)).unwrap_or(text.len()))
}

/// One release of a package: never a range, a tag such as `latest`, or a branch.
fn is_exact(version: &str) -> bool {
    let (version, build) = version.split_once('+').map_or((version, None), |(version, build)| (version, Some(build)));
    let (numbers, before) = version.split_once('-').map_or((version, None), |(numbers, before)| (numbers, Some(before)));
    let label = |b| alphanumeric(b) || matches!(b, b'.' | b'-');
    let mut count = 0;
    numbers.split('.').all(|number| {
        count += 1;
        is_word(number, 9, digit, digit)
    }) && count == 3
        && [before, build].into_iter().flatten().all(|text| is_word(text, 64, label, label))
}

fn is_commit(version: &str) -> bool {
    version.len() == 40 && version.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// npm's names: lower case, at most 214 characters.
fn is_npm_name(name: &str) -> bool {
    let first = |b| matches!(b, b'a'..=b'z' | b'0'..=b'9');
    is_word(name, 214, first, |b| first(b) || matches!(b, b'.' | b'_' | b'~' | b'-'))
}

/// The path of a script in its package, from the `/` before it.
fn is_script(file: &str) -> bool {
    let Some(file) = file.strip_prefix('/') else { return false };
    let first = |b| alphanumeric(b) || matches!(b, b'_' | b'~' | b'@' | b'+' | b'-');
    let part = |part: &str, most| is_word(part, most, first, |b| first(b) || b == b'.');
    let (folders, name) = file.rsplit_once('/').map_or((None, file), |(folders, name)| (Some(folders), name));
    let name = [".js", ".mjs", ".cjs"].iter().find_map(|ending| name.strip_suffix(ending));
    name.is_some_and(|name| part(name, 200)) && folders.is_none_or(|folders| folders.split('/').count() < PARTS && folders.split('/').all(|folder| part(folder, 200)))
}

/// Whether a text has 1 to `most` characters, begins with one of `first` and goes on with those of `others`.
fn is_word(text: &str, most: usize, first: impl Fn(u8) -> bool, others: impl Fn(u8) -> bool) -> bool {
    text.len() <= most && text.bytes().next().is_some_and(first) && text.bytes().skip(1).all(others)
}

fn alphanumeric(b: u8) -> bool {
    b.is_ascii_alphanumeric()
}

fn digit(b: u8) -> bool {
    b.is_ascii_digit()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_a_file_of_an_exact_version_at_either_host() {
        for (path, host) in [
            ("/npm/chart.js@4.4.1/dist/chart.umd.min.js", CodeHost::Jsdelivr),
            ("/npm/chart.js@4.4.1", CodeHost::Jsdelivr),
            ("/npm/d3@7.9.0/+esm", CodeHost::Jsdelivr),
            ("/npm/d3-array@3.2.4/src/index.js/+esm", CodeHost::Jsdelivr),
            ("/npm/@observablehq/plot@0.6.16/+esm", CodeHost::Jsdelivr),
            ("/npm/three@0.160.0/build/three.module.js", CodeHost::Jsdelivr),
            ("/npm/lit@3.1.0-next.1/index.mjs", CodeHost::Jsdelivr),
            ("/npm/lit@3.1.0+build-5/index.mjs", CodeHost::Jsdelivr),
            ("/gh/user/repo@1.2.3/dist/x.js", CodeHost::Jsdelivr),
            ("/gh/user/repo@0123456789abcdef0123456789abcdef01234567/x.cjs", CodeHost::Jsdelivr),
            ("/ajax/libs/three.js/r128/three.min.js", CodeHost::Cdnjs),
            ("/ajax/libs/Chart.js/4.4.1/chart.umd.min.js", CodeHost::Cdnjs),
        ] {
            let read = ScriptPath::read(path).unwrap_or_else(|fault| panic!("{path}: {fault:?}"));
            assert_eq!((read.host(), &**read.path()), (host, path));
        }
    }

    #[test]
    fn says_why_an_address_is_not_served() {
        for (path, fault) in [
            ("/npm/chart.js", Fault::Version),
            ("/npm/chart.js@4", Fault::Version),
            ("/npm/chart.js@4.4.1.2", Fault::Version),
            ("/npm/chart.js@^4.4.1/dist/chart.js", Fault::Version),
            ("/npm/chart.js@latest/dist/chart.js", Fault::Version),
            ("/gh/user/repo@main/x.js", Fault::Version),
            ("/gh/user/repo/x.js", Fault::Version),
            ("/ajax/libs/x/latest/x.js", Fault::Version),
            ("/npm/chart.js@4.4.1/dist/", Fault::Kind),
            ("/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css", Fault::Kind),
            ("/npm/x@1.0.0/x.js.map", Fault::Kind),
            ("/npm/x@1.0.0/x.wasm", Fault::Kind),
            ("/npm/x@1.0.0/index.html", Fault::Kind),
            ("/npm/Upper@1.0.0/x.js", Fault::Kind),
            ("/gh/user/repo@1.2.3", Fault::Kind),
            ("/ajax/libs/x/1.0.0/x.css", Fault::Kind),
            ("/combine/npm/a@1.0.0,npm/b@1.0.0", Fault::Form),
            ("/wp/plugin/x/1.0.0/x.js", Fault::Form),
            ("/w/alice/todo/", Fault::Form),
            ("/f/abc", Fault::Form),
            ("/npm/", Fault::Form),
            ("/npm/@scope", Fault::Form),
            ("/ajax/libs/x", Fault::Form),
            ("", Fault::Form),
        ] {
            assert_eq!(ScriptPath::read(path), Err(fault), "{path}");
        }
    }

    #[test]
    fn no_path_leads_out_of_its_package() {
        let deep = |folders: usize| format!("/npm/x@1.0.0/{}a.js", "a/".repeat(folders));
        for path in ["/npm/x@1.0.0/../../w/a/b.js", "/npm/x@1.0.0/%2e%2e/a.js", "/npm/x@1.0.0/.hidden.js", "/npm/x@1.0.0//a.js", "/npm/x@1.0.0/.js", &deep(16), &deep(300)] {
            assert!(ScriptPath::read(path).is_err(), "{path}");
        }
        assert!(ScriptPath::read(&deep(15)).is_ok());
    }
}
