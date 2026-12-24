use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use aws_lc_rs::encoding::AsDer as _;
use aws_lc_rs::rsa::KeySize;
use aws_lc_rs::signature::{KeyPair as _, RSA_PKCS1_2048_8192_SHA256, RsaKeyPair, UnparsedPublicKey};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use tilee_clock::Clock;

use crate::{Asked, Reply, Web};

/// The number of the app.
pub const APP: &str = "4242";
const SLUG: &str = "tilee-gallery-test";
const INSTALLATION: u32 = 77;

/// The files of a commit, by their paths.
type Files = BTreeMap<String, String>;

/// A pull request as it stands there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proposed {
    pub branch: String,
    pub title: String,
    pub text: String,
    pub is_open: bool,
    pub is_merged: bool,
}

#[derive(Clone)]
struct Commit {
    files: Files,
    message: String,
}

type Fails = Box<dyn Fn(&Asked) -> Option<Reply> + Send>;

struct State {
    commits: HashMap<String, Commit>,
    trees: HashMap<String, Files>,
    branches: BTreeMap<String, String>,
    pulls: Vec<Proposed>,
    /// The tokens that hold.
    tokens: Vec<String>,
    /// What happens to a request instead of an answer, each once.
    fails: VecDeque<Fails>,
    refuses_merges: Option<(u16, &'static str)>,
    is_installed: bool,
    can_write: bool,
    lists_all: bool,
    /// For how long a token holds.
    lives: Duration,
    clock: Clock,
    /// The last number that a commit, a tree or a token got.
    last: u32,
}

/// GitHub's REST API for one repository, on which our app is installed. It has branches, commits and pull requests, takes
/// what GitHub takes of what the hub asks, and fails as it is told.
pub struct GitHubStandIn {
    web: Web,
    state: Arc<Mutex<State>>,
    key: String,
}

impl State {
    fn name(&mut self) -> String {
        self.last += 1;
        format!("{:040x}", self.last)
    }

    fn commit(&mut self, files: Files, message: impl Into<String>) -> String {
        let name = self.name();
        self.commits.insert(name.clone(), Commit { files, message: message.into() });
        name
    }

    fn head(&self, branch: &str) -> Option<&Commit> {
        self.commits.get(self.branches.get(branch)?)
    }

    fn merge(&mut self, number: usize) {
        let files = self.head(&self.pulls[number - 1].branch).unwrap().files.clone();
        let commit = self.commit(files, format!("Merge pull request #{number}"));
        self.branches.insert("main".into(), commit);
        let pull = &mut self.pulls[number - 1];
        (pull.is_open, pull.is_merged) = (false, true);
    }
}

impl GitHubStandIn {
    /// The repository `owner/ideas`, with these files on its main branch.
    pub async fn start(files: &[(&str, &str)]) -> Self {
        let key = RsaKeyPair::generate(KeySize::Rsa2048).unwrap();
        let public = key.public_key().as_ref().to_vec();
        let der = STANDARD.encode(key.as_der().unwrap().as_ref());
        let lines: Vec<_> = der.as_bytes().chunks(64).map(|line| std::str::from_utf8(line).unwrap()).collect();
        let key = format!("-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n", lines.join("\n"));
        let mut state = State {
            commits: HashMap::new(),
            trees: HashMap::new(),
            branches: BTreeMap::new(),
            pulls: Vec::new(),
            tokens: Vec::new(),
            fails: VecDeque::new(),
            refuses_merges: None,
            is_installed: true,
            can_write: true,
            lists_all: true,
            lives: Duration::from_hours(1),
            clock: Clock::new(),
            last: 0,
        };
        let main = state.commit(files.iter().map(|(path, text)| ((*path).to_owned(), (*text).to_owned())).collect(), "Begin");
        state.branches.insert("main".into(), main);
        let state = Arc::new(Mutex::new(state));
        let of = Arc::clone(&state);
        let web = Web::start(None, move |asked| {
            let reply = answer(&mut of.lock().unwrap_or_else(PoisonError::into_inner), &public, &asked);
            async move { reply }
        });
        Self { web: web.await, state, key }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn url(&self) -> String {
        format!("http://{}", self.web.address)
    }

    /// What has to be in the file of the app's key.
    pub fn key(&self) -> &str {
        &self.key
    }

    /// Every request so far.
    pub fn asked(&self) -> Vec<Asked> {
        self.web.asked()
    }

    /// The requests so far that changed something in the repository, as `POST /git/trees`.
    pub fn changes(&self) -> Vec<String> {
        let changes = self.asked().into_iter().filter(|asked| asked.method != "GET");
        changes.filter_map(|asked| Some(format!("{} {}", asked.method, asked.path.strip_prefix("/repos/owner/ideas")?))).collect()
    }

    /// The files of a branch; none when there is no such branch.
    pub fn files(&self, branch: &str) -> Option<Files> {
        self.state().head(branch).map(|commit| commit.files.clone())
    }

    /// The message of a branch's last commit.
    pub fn message(&self, branch: &str) -> Option<String> {
        self.state().head(branch).map(|commit| commit.message.clone())
    }

    /// A maintainer puts a file on the main branch.
    pub fn write(&self, path: &str, text: &str) {
        let mut state = self.state();
        let mut files = state.head("main").unwrap().files.clone();
        files.insert(path.to_owned(), text.to_owned());
        let commit = state.commit(files, "Write");
        state.branches.insert("main".into(), commit);
    }

    /// Somebody makes a branch that is as the main one.
    pub fn branch(&self, name: &str) {
        let mut state = self.state();
        let main = state.branches["main"].clone();
        state.branches.insert(name.to_owned(), main);
    }

    /// The pull requests, of which the first has the number 1.
    pub fn pulls(&self) -> Vec<Proposed> {
        self.state().pulls.clone()
    }

    /// A maintainer merges a pull request.
    pub fn merge(&self, number: usize) {
        self.state().merge(number);
    }

    /// A maintainer closes one and does not merge it.
    pub fn close(&self, number: usize) {
        self.state().pulls[number - 1].is_open = false;
    }

    /// The next request for which this has a reply gets that one, and nothing is done.
    pub fn fail(&self, with: impl Fn(&Asked) -> Option<Reply> + Send + 'static) {
        self.state().fails.push_back(Box::new(with));
    }

    /// No pull request is merged from now on, for this reason.
    pub fn refuse_merges(&self, status: u16, words: &'static str) {
        self.state().refuses_merges = Some((status, words));
    }

    /// Whether the app is installed on the repository.
    pub fn installed(&self, is: bool) {
        self.state().is_installed = is;
    }

    /// Whether the app may change anything. That holds for tokens that are given from now on.
    pub fn may_write(&self, may: bool) {
        self.state().can_write = may;
    }

    /// Whether a list of all files has them all.
    pub fn lists_all(&self, does: bool) {
        self.state().lists_all = does;
    }

    /// Has it go by this clock, which a test moves, and not by the machine's.
    pub fn goes_by(&self, clock: &Clock) {
        self.state().clock = clock.clone();
    }

    /// For how long a token holds that is given from now on.
    pub fn tokens_live(&self, seconds: u64) {
        self.state().lives = Duration::from_secs(seconds);
    }

    /// The tokens that hold.
    pub fn tokens(&self) -> Vec<String> {
        self.state().tokens.clone()
    }

    /// Ends every token.
    pub fn end_tokens(&self) {
        self.state().tokens.clear();
    }
}

fn says(status: u16, body: &Value) -> Reply {
    Reply::Answer { status, headers: vec![("content-type", "application/json".into())], body: body.to_string().into() }
}

fn missing() -> Reply {
    says(404, &json!({ "message": "Not Found" }))
}

/// Whether a JWT is one that GitHub takes of the app with this key.
fn is_pass(jwt: &str, public: &[u8], clock: &Clock) -> bool {
    let is = || {
        let (said, signature) = jwt.rsplit_once('.')?;
        let (head, claims) = said.split_once('.')?;
        let read = |part: &str| serde_json::from_slice::<Value>(&URL_SAFE_NO_PAD.decode(part).ok()?).ok();
        let (head, claims) = (read(head)?, read(claims)?);
        let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
        UnparsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, public).verify(said.as_bytes(), &signature).ok()?;
        let now = clock.now().0 / 1000;
        let (from, until) = (claims["iat"].as_i64()?, claims["exp"].as_i64()?);
        Some(head["alg"] == "RS256" && claims["iss"] == APP && from <= now && until > now && until <= now + 600)
    };
    is() == Some(true)
}

fn answer(state: &mut State, public: &[u8], asked: &Asked) -> Reply {
    if let Some((at, reply)) = state.fails.iter().enumerate().find_map(|(at, fails)| Some((at, fails(asked)?))) {
        drop(state.fails.remove(at));
        return reply;
    }
    let bearer = asked.header("authorization").and_then(|bearer| bearer.strip_prefix("Bearer ")).unwrap_or_default();
    let body: Value = serde_json::from_slice(&asked.body).unwrap_or_default();
    let (path, query) = asked.path.split_once('?').unwrap_or((&asked.path, ""));
    let method = &asked.method[..];
    let tokens = format!("/app/installations/{INSTALLATION}/access_tokens");
    if path == "/app" || path == "/repos/owner/ideas/installation" || path == tokens {
        return match method {
            _ if !is_pass(bearer, public, &state.clock) => says(401, &json!({ "message": "A JSON web token could not be decoded" })),
            "GET" if path == "/app" => says(200, &json!({ "id": 4242, "slug": SLUG })),
            _ if !state.is_installed => missing(),
            "GET" => says(200, &json!({ "id": INSTALLATION })),
            _ => give_token(state, &body),
        };
    }
    if !state.tokens.iter().any(|token| token == bearer) {
        return says(401, &json!({ "message": "Bad credentials" }));
    }
    let Some(path) = path.strip_prefix("/repos/owner/ideas") else { return missing() };
    let parts: Vec<_> = path.split('/').skip(1).collect();
    if method != "GET" && !state.can_write {
        return says(403, &json!({ "message": "Resource not accessible by integration" }));
    }
    match (method, &parts[..]) {
        ("GET", []) => says(200, &json!({ "default_branch": "main" })),
        ("GET", ["git", "ref", "heads", branch]) => state.branches.get(*branch).map_or_else(missing, |sha| says(200, &json!({ "object": { "sha": sha } }))),
        ("GET", ["git", "commits", sha]) => {
            let Some(Commit { files, message }) = state.commits.get(*sha).cloned() else { return missing() };
            let tree = state.name();
            state.trees.insert(tree.clone(), files);
            says(200, &json!({ "sha": sha, "tree": { "sha": tree }, "message": message }))
        }
        ("GET", ["git", "trees", sha]) => {
            let Some(Commit { files, .. }) = state.commits.get(*sha) else { return missing() };
            let folders = files.keys().filter_map(|path| path.rsplit_once('/')).map(|(folder, _)| json!({ "path": folder, "type": "tree" }));
            let all: Vec<_> = folders.chain(files.keys().map(|path| json!({ "path": path, "type": "blob" }))).collect();
            says(200, &json!({ "tree": all, "truncated": !state.lists_all }))
        }
        ("GET", ["contents", ..]) => {
            let commit = query.strip_prefix("ref=").and_then(|sha| state.commits.get(sha));
            commit.and_then(|commit| contents(&commit.files, &parts[1..].join("/"))).unwrap_or_else(missing)
        }
        ("POST", ["git", "trees"]) => {
            let mut files = state.trees[body["base_tree"].as_str().unwrap()].clone();
            for one in body["tree"].as_array().unwrap() {
                let path = one["path"].as_str().unwrap();
                match one["content"].as_str() {
                    Some(text) => _ = files.insert(path.to_owned(), text.to_owned()),
                    None if one["type"] == "tree" => files.retain(|file, _| !file.starts_with(&format!("{path}/"))),
                    None => _ = files.remove(path),
                }
            }
            let sha = state.name();
            state.trees.insert(sha.clone(), files);
            says(201, &json!({ "sha": sha }))
        }
        ("POST", ["git", "commits"]) => {
            let files = state.trees[body["tree"].as_str().unwrap()].clone();
            says(201, &json!({ "sha": state.commit(files, body["message"].as_str().unwrap()) }))
        }
        ("POST", ["git", "refs"]) => {
            let branch = body["ref"].as_str().unwrap().strip_prefix("refs/heads/").unwrap();
            if state.branches.contains_key(branch) {
                return says(422, &json!({ "message": "Reference already exists" }));
            }
            state.branches.insert(branch.to_owned(), body["sha"].as_str().unwrap().to_owned());
            says(201, &json!({}))
        }
        ("DELETE", ["git", "refs", "heads", branch]) => match state.branches.remove(*branch) {
            Some(_) => Reply::status(204),
            None => says(422, &json!({ "message": "Reference does not exist" })),
        },
        ("GET", ["pulls"]) => {
            let of = |pull: &Proposed| pull.is_open && query == format!("state=open&head=owner%3A{}", pull.branch);
            let open: Vec<_> = (1..).zip(&state.pulls).filter(|(_, pull)| of(pull)).map(|(number, pull)| shown(number, pull)).collect();
            says(200, &json!(open))
        }
        ("POST", ["pulls"]) => {
            let field = |name: &str| body[name].as_str().unwrap().to_owned();
            let branch = field("head");
            if !state.branches.contains_key(&branch) || state.pulls.iter().any(|pull| pull.is_open && pull.branch == branch) {
                return says(422, &json!({ "message": "Validation Failed" }));
            }
            state.pulls.push(Proposed { branch, title: field("title"), text: field("body"), is_open: true, is_merged: false });
            says(201, &shown(state.pulls.len(), &state.pulls[state.pulls.len() - 1]))
        }
        (_, ["pulls", number, rest @ ..]) => {
            let Some(number) = number.parse::<usize>().ok().filter(|number| (1..=state.pulls.len()).contains(number)) else { return missing() };
            match (method, rest, state.refuses_merges) {
                ("PUT", ["merge"], Some((status, words))) => return says(status, &json!({ "message": words })),
                ("PUT", ["merge"], None) if !state.pulls[number - 1].is_open => return says(405, &json!({ "message": "Pull Request is not mergeable" })),
                ("PUT", ["merge"], None) => {
                    state.merge(number);
                    return says(200, &json!({ "merged": true }));
                }
                ("PATCH", [], _) => state.pulls[number - 1].is_open = false,
                _ => {}
            }
            says(200, &shown(number, &state.pulls[number - 1]))
        }
        _ => missing(),
    }
}

/// A token as long as GitHub's own are, with what stands in them.
fn give_token(state: &mut State, asked: &Value) -> Reply {
    if asked["repositories"] != json!(["ideas"]) || asked["permissions"] != json!({ "contents": "write", "pull_requests": "write" }) {
        return says(422, &json!({ "message": "There is at least one repository that does not exist or is not accessible" }));
    }
    let token = format!("ghs_{}.{}", state.name(), "stand-in_".repeat(40));
    state.tokens.push(token.clone());
    // GitHub says it in whole seconds.
    let ends = format!("{}Z", (state.clock.now() + state.lives).to_string().split('.').next().unwrap());
    let may = if state.can_write { "write" } else { "read" };
    says(201, &json!({ "token": token, "expires_at": ends, "permissions": { "contents": may, "pull_requests": may, "metadata": "read" } }))
}

fn contents(files: &Files, path: &str) -> Option<Reply> {
    if let Some(text) = files.get(path) {
        // In lines, as GitHub gives it.
        let lines: Vec<_> = STANDARD.encode(text).into_bytes().chunks(60).map(|line| String::from_utf8(line.to_vec()).unwrap()).collect();
        return Some(says(200, &json!({ "type": "file", "encoding": "base64", "content": lines.join("\n") })));
    }
    let mut within = BTreeMap::new();
    for rest in files.keys().filter_map(|file| file.strip_prefix(path)?.strip_prefix('/')) {
        let (name, kind) = rest.split_once('/').map_or((rest, "file"), |(folder, _)| (folder, "dir"));
        within.insert(name, kind);
    }
    let within: Vec<_> = within.into_iter().map(|(name, kind)| json!({ "path": format!("{path}/{name}"), "type": kind })).collect();
    (!within.is_empty()).then(|| says(200, &json!(within)))
}

fn shown(number: usize, pull: &Proposed) -> Value {
    json!({ "number": number, "state": if pull.is_open { "open" } else { "closed" }, "merged": pull.is_merged })
}
