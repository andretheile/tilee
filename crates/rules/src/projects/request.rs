//! What a workspace's runner asks its person about a project, on the wire from the runner to the hub.

use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{Address, Commit, Host, Hosts, Lock, Name, PackageName, Packages};
use crate::checked::words;
use crate::hash::Sha256;
use crate::json;
use crate::secrets::SecretName;
use crate::text::{code_points, hides_in_lines, is_hidden};

/// A request to add a project, or to change one of the person's. A runner makes it of what it found, and the hub takes
/// only what has this type: whatever is read into it is checked, field by field.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(try_from = "Value")]
pub struct Request {
    pub name: Name,
    /// The hosts that its programs are to reach.
    pub hosts: Hosts,
    /// What it is for, in the builder's words. For a change these are the project's own.
    pub purpose: Text<300>,
    pub of: Of,
}

/// What the project is made of, after the person's yes.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Of {
    Repository(Box<Repository>),
    /// Nothing is fetched before the yes, so the lock is all there is to know.
    Packages {
        #[serde(flatten)]
        packages: Packages,
        /// The lock that the project is at. None: the project is new.
        #[serde(rename = "fromLock", skip_serializing_if = "Option::is_none")]
        from: Option<Sha256>,
    },
}

/// A repository at a commit, and what the runner saw of it there. Of a new one that is read with a secret nothing was
/// seen, because the secret goes nowhere before the yes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Repository {
    #[serde(rename = "url")]
    pub address: Address,
    pub commit: Commit,
    /// The commit that the project is at. None: the project is new.
    #[serde(rename = "fromCommit", default, skip_serializing_if = "is_default")]
    pub from: Option<Commit>,
    /// How the builder named the commit: `commit`, or `tag` and the tag.
    #[serde(default, skip_serializing_if = "is_default")]
    pub how: Option<Text<210>>,
    /// The page tells by this one, which is always said, whether something was seen of a new repository.
    #[serde(default)]
    pub fetch_secret: Option<FetchSecret>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub committed_at: Option<Text<40>>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub licence: Option<Licence>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub file_count: Option<u64>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub locks: List<LockFile, 6>,
    /// Whether every package that its lock file pins has a hash. Without one, the same version need not be the same file.
    #[serde(default, skip_serializing_if = "is_default")]
    pub hashed: Option<bool>,

    // What lies between the two commits, for a change to another commit.
    #[serde(default, skip_serializing_if = "is_default")]
    pub history: Option<History>,
    /// How many commits lie between. None: they were not counted.
    #[serde(default, skip_serializing_if = "is_default")]
    pub commits: Option<u64>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub subjects: List<Subject, 200>,
    /// How many more there are than `subjects` has.
    #[serde(default, skip_serializing_if = "is_default")]
    pub subjects_more: u64,
    #[serde(default, skip_serializing_if = "is_default")]
    pub changed: List<ChangedFile, 300>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub changed_more: u64,
    #[serde(default, skip_serializing_if = "is_default")]
    pub lock_files: List<LockFile, 6>,
    /// What changes in the lock files, and so in what will be installed.
    #[serde(default, skip_serializing_if = "is_default")]
    pub lock_diff: Option<Text<{ 64 * 1024 }, true>>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub lock_diff_bytes: u64,
    #[serde(default, skip_serializing_if = "is_default")]
    pub lock_diff_cut: bool,
}

/// The person's secret that a repository is read with, and the one host it goes to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FetchSecret {
    pub name: SecretName,
    pub host: Host,
}

/// A repository's licence as it states it: a file and its first line, or a field of its manifest.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Licence {
    #[serde(default, skip_serializing_if = "is_default")]
    pub file: Option<Text<100>>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub line: Option<Text<160>>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub spdx: Option<Text<80>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "CommitSubject")]
pub struct Subject {
    pub commit: Commit,
    pub subject: Text<200>,
}

/// A file that differs, with the lines added and removed. None: it is no text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ChangedFile {
    pub path: Text<300>,
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

words! {
    /// Whether a new commit continues the one that a project is at.
    #[schemars(rename = "RepositoryHistory")]
    History, "a history" {
        Continues = "continues",
        Rewritten = "rewritten",
        /// Too many commits lie between to say.
        Unknown = "unknown",
        /// The repository no longer has the commit that the project is at.
        Gone = "gone",
    }
}

words! {
    /// A file by which a repository says exactly what is installed for it.
    LockFile, "a lock file" {
        RequirementsLock = "requirements.lock",
        Requirements = "requirements.txt",
        Uv = "uv.lock",
        Npm = "package-lock.json",
        Yarn = "yarn.lock",
        Pnpm = "pnpm-lock.yaml",
    }
}

/// A text of at most `MAX` characters that hides none of them. It is one line, unless it may have `LINES`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String", into = "String")]
#[schemars(inline)]
pub struct Text<const MAX: usize, const LINES: bool = false>(String);

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NoText {
    #[error("longer than {0} characters")]
    Long(usize),
    #[error("holds a control character, one that changes the direction of text, or another that does not show")]
    Hides,
}

/// At most `MAX` of something.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "Vec<T>", bound(deserialize = "T: Deserialize<'de>"))]
#[schemars(inline)]
pub struct List<T, const MAX: usize>(Vec<T>);

/// A list with more than it may have.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("has more than {0} entries")]
pub struct TooMany(usize);

words! {
    /// Whether a project is new, or goes to another version.
    #[schemars(rename = "ProjectRequestKind")]
    Kind, "a kind of request" { Add = "add", Update = "update" }
}

words! {
    /// Only a request about packages says what it is about.
    Source, "a source" { Packages = "packages" }
}

/// What every request says on the wire, besides what it is about.
#[derive(Serialize, Deserialize)]
struct Head {
    kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<Source>,
    name: Name,
    hosts: Hosts,
    purpose: Text<300>,
}

/// What a request about packages says besides.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SentPackages {
    package: PackageName,
    lock: Lock,
    from_lock: Option<Sha256>,
}

impl Request {
    /// The most bytes that the hub takes, as JSON.
    pub const MAX_BYTES: usize = 256 * 1024;

    /// Whether it changes a project that the person has.
    pub fn is_update(&self) -> bool {
        match &self.of {
            Of::Repository(repository) => repository.from.is_some(),
            Of::Packages { from, .. } => from.is_some(),
        }
    }

    /// The same request within [`Request::MAX_BYTES`]. What is too much of a repository's is cut where the page says
    /// that it is: first the end of the lock files' change, then the last subjects and files, which it counts.
    pub fn fitted(mut self) -> Self {
        // The numbers of what is left out grow by a few digits.
        let most = Self::MAX_BYTES - 512;
        let mut over = json::stringify(&serde_json::to_value(&self).unwrap_or_default()).len().saturating_sub(most);
        if let Of::Repository(repository) = &mut self.of {
            repository.cut(&mut over);
        }
        self
    }
}

impl Repository {
    /// A repository of which nothing is known but where it is.
    pub fn at(address: Address, commit: Commit) -> Self {
        Self {
            address,
            commit,
            from: None,
            how: None,
            fetch_secret: None,
            committed_at: None,
            licence: None,
            bytes: None,
            file_count: None,
            locks: List::default(),
            hashed: None,
            history: None,
            commits: None,
            subjects: List::default(),
            subjects_more: 0,
            changed: List::default(),
            changed_more: 0,
            lock_files: List::default(),
            lock_diff: None,
            lock_diff_bytes: 0,
            lock_diff_cut: false,
        }
    }

    /// Leaves out what is `over`, in bytes of JSON.
    fn cut(&mut self, over: &mut usize) {
        /// Some of the change always stays, because the page takes none for "What will be installed does not change".
        const KEPT: usize = 2000;
        if let Some(Text(diff)) = &mut self.lock_diff {
            while *over > 0 && diff.len() > KEPT {
                let bytes = diff.pop().map_or(0, |c| if matches!(c, '"' | '\\' | '\n' | '\t') { 2 } else { c.len_utf8() });
                *over = over.saturating_sub(bytes);
                self.lock_diff_cut = true;
            }
        }
        self.subjects_more += self.subjects.cut(over);
        self.changed_more += self.changed.cut(over);
    }

    /// Why no request says this of a repository, though each field alone may say it.
    fn problem(&self) -> Option<&'static str> {
        let secret = self.fetch_secret.as_ref()?;
        if self.from.is_some() {
            return Some("an update keeps the secret the person agreed to");
        }
        (*secret.host != *self.address.host()).then_some("a secret is agreed for the repository's own host only")
    }
}

impl TryFrom<Value> for Request {
    type Error = String;

    fn try_from(sent: Value) -> Result<Self, String> {
        let Value::Object(fields) = sent else { return Err("must be an object".to_owned()) };
        let (head, body): (Map<_, _>, Map<_, _>) = fields.into_iter().partition(|(name, _)| matches!(name.as_str(), "kind" | "source" | "name" | "hosts" | "purpose"));
        let Head { kind, source, name, hosts, purpose } = read(head)?;
        let of = if source.is_some() {
            let SentPackages { package, lock, from_lock } = read(body)?;
            Of::Packages { packages: Packages::new(package, lock).map_err(|error| error.to_string())?, from: from_lock }
        } else {
            let repository: Box<Repository> = read(body)?;
            if let Some(problem) = repository.problem() {
                return Err(problem.to_owned());
            }
            Of::Repository(repository)
        };
        let request = Self { name, hosts, purpose, of };
        match (kind, request.is_update()) {
            (Kind::Update, false) => Err("an update names the commit or the lock it starts from".to_owned()),
            (Kind::Add, true) => Err("an add starts from no commit and no lock".to_owned()),
            _ => Ok(request),
        }
    }
}

/// Reads fields into what they are; an error names the one it is about.
fn read<T: DeserializeOwned>(fields: Map<String, Value>) -> Result<T, String> {
    serde_path_to_error::deserialize(Value::Object(fields)).map_err(|error| error.to_string())
}

impl Serialize for Request {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Written<'a> {
            #[serde(flatten)]
            head: Head,
            #[serde(flatten)]
            of: &'a Of,
        }
        let head = Head {
            kind: if self.is_update() { Kind::Update } else { Kind::Add },
            source: matches!(self.of, Of::Packages { .. }).then_some(Source::Packages),
            name: self.name.clone(),
            hosts: self.hosts.clone(),
            purpose: self.purpose.clone(),
        };
        Written { head, of: &self.of }.serialize(serializer)
    }
}

fn is_default<T: Default + PartialEq>(value: &T) -> bool {
    *value == T::default()
}

impl<const MAX: usize, const LINES: bool> TryFrom<String> for Text<MAX, LINES> {
    type Error = NoText;

    fn try_from(text: String) -> Result<Self, NoText> {
        if code_points(&text) > MAX {
            return Err(NoText::Long(MAX));
        }
        let hides = if LINES { hides_in_lines(&text) } else { text.contains(is_hidden) };
        if hides { Err(NoText::Hides) } else { Ok(Self(text)) }
    }
}

impl<const MAX: usize, const LINES: bool> TryFrom<&str> for Text<MAX, LINES> {
    type Error = NoText;

    fn try_from(text: &str) -> Result<Self, NoText> {
        Self::try_from(text.to_owned())
    }
}

impl<const MAX: usize, const LINES: bool> From<Text<MAX, LINES>> for String {
    fn from(text: Text<MAX, LINES>) -> Self {
        text.0
    }
}

impl<const MAX: usize, const LINES: bool> std::ops::Deref for Text<MAX, LINES> {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl<T: Serialize, const MAX: usize> List<T, MAX> {
    /// Leaves out the last ones until nothing is `over`, and says how many.
    fn cut(&mut self, over: &mut usize) -> u64 {
        let mut gone = 0;
        while *over > 0
            && let Some(last) = self.0.pop()
        {
            let bytes = json::stringify(&serde_json::to_value(&last).unwrap_or_default()).len();
            *over = over.saturating_sub(bytes);
            gone += 1;
        }
        gone
    }
}

impl<T, const MAX: usize> Default for List<T, MAX> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T, const MAX: usize> TryFrom<Vec<T>> for List<T, MAX> {
    type Error = TooMany;

    fn try_from(all: Vec<T>) -> Result<Self, TooMany> {
        if all.len() > MAX { Err(TooMany(MAX)) } else { Ok(Self(all)) }
    }
}

impl<T, const MAX: usize> std::ops::Deref for List<T, MAX> {
    type Target = [T];

    fn deref(&self) -> &[T] {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    /// A request's JSON with some of its fields other ones; a null takes a field away.
    fn with(mut request: Value, fields: Value) -> Value {
        let (Value::Object(request_fields), Value::Object(fields)) = (&mut request, fields) else { panic!("objects") };
        for (name, value) in fields {
            if value.is_null() {
                request_fields.remove(&name);
            } else {
                request_fields.insert(name, value);
            }
        }
        request
    }

    fn update() -> Value {
        json!({
            "kind": "update", "name": "coach", "hosts": ["api.example.com"], "purpose": "Plans my runs",
            "url": "https://git.example/anna/coach.git", "commit": B, "fromCommit": A, "how": "tag v2", "fetchSecret": null,
            "committedAt": "2026-12-24T09:00:00+01:00", "licence": { "file": "LICENSE", "line": "MIT License" }, "hashed": false,
            "history": "continues", "commits": 201, "subjects": [{ "commit": B, "subject": "v2" }], "subjectsMore": 200,
            "changed": [{ "path": "coach.py", "added": 3, "removed": 0 }, { "path": "logo.png", "added": null, "removed": null }], "changedMore": 1,
            "lockFiles": ["requirements.txt"], "lockDiff": "-tinydep==1.0.0\n+tinydep==1.0.1\n", "lockDiffBytes": 34,
        })
    }

    fn add() -> Value {
        json!({
            "kind": "add", "name": "coach", "hosts": [], "purpose": "Plans my runs", "url": "https://git.example/anna/coach.git", "commit": A, "how": "commit",
            "fetchSecret": { "name": "COACH_KEY", "host": "git.example" },
        })
    }

    fn packages() -> Value {
        let lock = format!("coach==1.4.0 --hash=sha256:{}\n", "a".repeat(64));
        json!({ "kind": "add", "source": "packages", "name": "coach", "hosts": [], "purpose": "Plans my runs", "package": "coach", "lock": lock })
    }

    fn why(request: Value) -> String {
        Request::try_from(request).unwrap_err()
    }

    #[test]
    fn a_request_is_written_as_it_was_read() {
        for sent in [update(), add(), packages(), with(packages(), json!({ "kind": "update", "fromLock": "b".repeat(64) }))] {
            let request: Request = serde_json::from_value(sent.clone()).unwrap();
            assert_eq!(request.is_update(), sent["kind"] == "update");
            assert_eq!(serde_json::to_value(&request).unwrap(), sent);
        }
    }

    #[test]
    fn a_request_says_what_an_add_or_an_update_may() {
        assert_eq!(why(with(update(), json!({ "fromCommit": null }))), "an update names the commit or the lock it starts from");
        assert_eq!(why(with(packages(), json!({ "kind": "update" }))), "an update names the commit or the lock it starts from");
        assert_eq!(why(with(add(), json!({ "fromCommit": A, "fetchSecret": null }))), "an add starts from no commit and no lock");
        assert_eq!(why(with(update(), json!({ "fetchSecret": { "name": "COACH_KEY", "host": "git.example" } }))), "an update keeps the secret the person agreed to");
        assert_eq!(why(with(add(), json!({ "fetchSecret": { "name": "COACH_KEY", "host": "other.example" } }))), "a secret is agreed for the repository's own host only");
        assert_eq!(why(with(packages(), json!({ "package": "pandas" }))), "package pandas is not a line of the lock");
    }

    #[test]
    fn a_refusal_names_the_field() {
        let rocket = "\u{1f680}";
        assert!(Request::try_from(with(update(), json!({ "subjects": [{ "commit": B, "subject": rocket.repeat(200) }] }))).is_ok());
        for (request, about) in [
            (with(update(), json!({ "subjects": [{ "commit": B, "subject": rocket.repeat(201) }] })), "subjects[0].subject: longer than 200 characters"),
            (with(update(), json!({ "purpose": "a\nb" })), "purpose: holds a control character"),
            (with(update(), json!({ "lockDiff": "a\r" })), "lockDiff: holds a control character"),
            (with(update(), json!({ "hosts": ["a.example", "10.0.0.1"] })), "hosts[1]: not a host name"),
            (with(update(), json!({ "name": "public" })), "name: \"public\" is reserved"),
            (with(update(), json!({ "changed": vec![json!({ "path": "a", "added": 1, "removed": 1 }); 301] })), "changed: has more than 300 entries"),
            (with(update(), json!({ "bytes": -1 })), "bytes: "),
            (with(update(), json!({ "commit": "main" })), "commit: not a full commit"),
            (with(update(), json!({ "url": "https://git.example/a" })), "url: the path of the address"),
            (with(update(), json!({ "url": null })), "missing field `url`"),
            (with(update(), json!({ "constructor": 1 })), "constructor: unknown field"),
            (with(packages(), json!({ "url": "https://git.example/a/b" })), "url: unknown field"),
            (with(packages(), json!({ "source": "repository" })), "source: "),
            (with(packages(), json!({ "lock": "coach" })), "lock: line 1 of the lock is not"),
            (json!([]), "must be an object"),
        ] {
            let why = why(request);
            assert!(why.starts_with(about), "{why}");
        }
    }

    #[test]
    fn what_is_too_much_is_cut_where_the_page_says_so() {
        let bytes = |request: &Request| serde_json::to_string(request).unwrap().len();
        let small: Request = update().try_into().unwrap();
        assert_eq!(small.clone().fitted(), small);

        let subjects = vec![json!({ "commit": B, "subject": "中".repeat(200) }); 200];
        let big = with(update(), json!({ "lockDiff": "中\n".repeat(32 * 1024), "subjects": subjects, "subjectsMore": 0 }));
        let whole: Request = big.clone().try_into().unwrap();
        let Of::Repository(cut) = whole.clone().fitted().of else { panic!("a repository") };
        assert!(bytes(&whole) > Request::MAX_BYTES);
        // The lock files' change alone is cut, and by no more than it has to be.
        assert!((Request::MAX_BYTES - 1024..=Request::MAX_BYTES).contains(&bytes(&whole.fitted())));
        assert!(cut.lock_diff_cut);
        assert_eq!((cut.subjects.len(), cut.subjects_more), (200, 0));

        let files = vec![json!({ "path": "\u{1f680}".repeat(300), "added": 1, "removed": 1 }); 300];
        let whole: Request = with(big, json!({ "changed": files })).try_into().unwrap();
        let fitted = whole.fitted();
        assert!((Request::MAX_BYTES - 2048..=Request::MAX_BYTES).contains(&bytes(&fitted)));
        let Of::Repository(cut) = &fitted.of else { panic!("a repository") };
        assert!(cut.lock_diff.as_ref().is_some_and(|diff| diff.len() > 1900));
        assert_eq!((cut.subjects.len(), cut.subjects_more), (0, 200));
        assert_eq!(cut.changed.len() as u64 + cut.changed_more, 301);
        assert_eq!(Request::try_from(serde_json::to_value(&fitted).unwrap()), Ok(fitted));
    }
}
