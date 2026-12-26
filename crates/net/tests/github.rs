//! A repository against a stand-in for GitHub.

use std::time::Duration;

use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use tempfile::TempDir;
use tilee_clock::Clock;
use tilee_net::{AppSettings, AppStanding, Change, Folder, Net, Parts, Pull, Repository, RepositoryFailure};
use tilee_stand_ins::{APP, GitHubStandIn, Reply};

const TALLY: [(&str, &str); 4] = [("README.md", "# Ideas"), ("tiles/tally/idea.json", "{}"), ("tiles/tally/old.css", "old"), ("tiles/tally/parts/a.js", "old")];

struct World {
    github: GitHubStandIn,
    repository: Repository,
    folder: TempDir,
    clock: Clock,
}

impl World {
    /// With a patience that makes 15 seconds of the server a quarter of one here.
    async fn new() -> Self {
        let github = GitHubStandIn::start(&TALLY).await;
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("key.pem"), github.key()).unwrap();
        let settings = AppSettings { app: APP.into(), key_file: folder.path().join("key.pem"), url: github.url().parse().unwrap(), owner: "owner".into(), name: "ideas".into() };
        let net = Net::new(Parts { patience: Duration::from_millis(333), ..Parts::default() }).unwrap();
        let clock = Clock::new();
        github.goes_by(&clock);
        Self { repository: Repository::new(settings, net, clock.clone()).unwrap(), github, folder, clock }
    }

    /// Proposes these files in the place of the tile.
    async fn proposes(&self, files: &[(&str, &str)]) -> Result<u32, RepositoryFailure> {
        let change = Change {
            branch: "tile-tally-v2",
            message: "tiles/tally: version 2\n\nFiles: sha256 abc\n",
            text: "A tile.",
            folders: vec![Folder { path: "tiles/tally".into(), files: files.to_vec() }],
            files: Vec::new(),
        };
        self.repository.main().await?.propose(&change).await
    }

    /// The next request to a path that ends so gets this.
    fn fails(&self, method: &'static str, path: &'static str, reply: impl Fn() -> Reply + Send + 'static) {
        self.github.fail(move |asked| (asked.method == method && asked.path.split('?').next().unwrap().ends_with(path)).then(&reply));
    }
}

fn failure(code: &'static str, status: impl Into<Option<u16>>) -> impl Fn(&RepositoryFailure) -> bool {
    let status = status.into();
    move |failure| failure.code == code && failure.status == status
}

#[tokio::test]
async fn a_change_replaces_whole_folders_and_is_proposed_as_one_pull_request() {
    let world = World::new().await;
    assert_eq!(world.proposes(&[("idea.json", "{ \"version\": 2 }"), ("index.html", "<p>")]).await, Ok(1));
    let files = world.github.files("tile-tally-v2").unwrap();
    let expected = [("README.md", "# Ideas"), ("tiles/tally/idea.json", "{ \"version\": 2 }"), ("tiles/tally/index.html", "<p>")];
    assert_eq!(files.iter().map(|(path, text)| (&**path, &**text)).collect::<Vec<_>>(), expected);
    assert_eq!(world.github.changes(), ["POST /git/trees", "POST /git/commits", "POST /git/refs", "POST /pulls"]);
    let pull = world.github.pulls().remove(0);
    assert_eq!((&*pull.branch, &*pull.title, &*pull.text), ("tile-tally-v2", "tiles/tally: version 2", "A tile."));
    // The main branch is as it was, until somebody takes the change.
    assert_eq!(world.repository.main().await.unwrap().file("tiles/tally/idea.json").await, Ok(Some("{}".into())));
    assert_eq!(world.repository.pull(1).await, Ok(Pull::Open));
    assert_eq!(world.repository.merge(1).await, Ok(()));
    assert_eq!(world.repository.pull(1).await, Ok(Pull::Merged));
    let main = world.repository.main().await.unwrap();
    assert_eq!(main.files().await.unwrap(), ["README.md", "tiles/tally/idea.json", "tiles/tally/index.html"]);
    assert_eq!(main.file("tiles/tally/old.css").await, Ok(None));
    assert_eq!(world.repository.remove_branch("tile-tally-v2").await, Ok(true));
    assert_eq!(world.repository.remove_branch("tile-tally-v2").await, Ok(false));
}

#[tokio::test]
async fn a_change_of_a_file_leaves_what_stands_beside_it() {
    let world = World::new().await;
    world.github.write("looks/harbour.json", "1");
    world.github.write("looks/kiosk.json", "1");
    let files = vec![("looks/harbour.json".to_owned(), "2")];
    let change = Change { branch: "look-harbour-v2", message: "looks/harbour.json: version 2", text: "A look.", folders: Vec::new(), files };
    world.repository.main().await.unwrap().propose(&change).await.unwrap();
    let there = world.github.files("look-harbour-v2").unwrap();
    assert_eq!((&*there["looks/harbour.json"], &*there["looks/kiosk.json"]), ("2", "1"));
}

#[tokio::test]
async fn what_broke_off_is_gone_on_with() {
    let world = World::new().await;
    let files = [("idea.json", "{ \"version\": 2 }")];
    world.fails("POST", "/pulls", || Reply::Silence);
    assert!(world.proposes(&files).await.is_err_and(|error| failure("timeout", None)(&error)));
    assert_eq!(world.proposes(&files).await, Ok(1));
    // It is there, and asking again makes no second one.
    assert_eq!(world.proposes(&files).await, Ok(1));
    assert_eq!(world.github.changes(), ["POST /git/trees", "POST /git/commits", "POST /git/refs", "POST /pulls", "POST /pulls"]);
    assert_eq!(world.github.pulls().len(), 1);
}

#[tokio::test]
async fn a_branch_with_something_else_is_left_alone() {
    let world = World::new().await;
    world.github.branch("tile-tally-v2");
    let error = world.proposes(&[]).await.unwrap_err();
    assert_eq!((error.code, &*error.detail), ("branch", "tile-tally-v2"));
    assert!(world.github.changes().is_empty());
}

#[tokio::test]
async fn a_pull_request_is_closed_or_found_merged() {
    let world = World::new().await;
    world.proposes(&[("idea.json", "2")]).await.unwrap();
    assert_eq!(world.repository.close(1).await, Ok(Pull::Closed));
    world.proposes(&[("idea.json", "2")]).await.unwrap();
    world.github.merge(2);
    assert_eq!(world.repository.close(2).await, Ok(Pull::Merged));
    world.github.refuse_merges(405, "At least 1 approving review is required");
    let error = world.repository.merge(1).await.unwrap_err();
    assert_eq!((error.code, error.status, &*error.detail), ("merge", Some(405), "At least 1 approving review is required"));
}

#[tokio::test]
async fn a_token_is_used_until_it_is_about_to_end_and_renewed_when_github_ends_it() {
    let world = World::new().await;
    let new_tokens = || world.github.asked().iter().filter(|asked| asked.path.ends_with("/access_tokens")).count();
    assert_eq!(world.repository.standing().await, Ok(AppStanding { login: "tilee-gallery-test[bot]".into(), can_write: true }));
    let minutes = async |more: i64| {
        world.clock.move_by(more * 60_000);
        world.repository.main().await.unwrap();
        new_tokens()
    };
    assert_eq!((minutes(54).await, minutes(2).await), (1, 2));
    world.github.end_tokens();
    world.repository.main().await.unwrap();
    assert_eq!(new_tokens(), 3);
    world.github.end_tokens();
    world.github.tokens_live(4 * 60);
    world.repository.main().await.unwrap();
    let before = new_tokens();
    world.repository.pull(1).await.unwrap_err();
    assert_eq!(new_tokens(), before + 1);
}

#[tokio::test]
async fn a_failure_says_what_does_not_work() {
    let world = World::new().await;
    let repository = &world.repository;
    let fails = async |is: &dyn Fn(&RepositoryFailure) -> bool| {
        let error = repository.main().await.err().unwrap();
        assert!(is(&error), "{error:?}");
        error
    };
    world.github.installed(false);
    assert!(fails(&failure("repository", 404)).await.is_of_the_app());
    world.github.installed(true);
    world.github.may_write(false);
    assert_eq!(repository.standing().await.map(|standing| standing.can_write), Ok(false));
    assert!(failure("token", 403)(&world.proposes(&[]).await.unwrap_err()));
    world.fails("GET", "/heads/main", || Reply::status(302).with("location", "https://example.org/elsewhere"));
    assert!(!fails(&failure("redirect", 302)).await.is_of_the_app());
    world.fails("GET", "/heads/main", || Reply::ok(vec![b' '; 1024 * 1024 + 1]));
    fails(&failure("too_large", 200)).await;
    world.fails("GET", "/heads/main", || Reply::ok("<html>"));
    fails(&failure("invalid", 200)).await;
    world.fails("GET", "/heads/main", || Reply::Raw(b"what".to_vec()));
    fails(&failure("network", None)).await;
    world.github.lists_all(false);
    assert!(repository.main().await.unwrap().files().await.is_err_and(|error| error.code == "tree_truncated"));
    std::fs::write(world.folder.path().join("key.pem"), "gone").unwrap();
    world.github.end_tokens();
    let error = fails(&failure("token", None)).await;
    assert_eq!(error.detail, "the App's private key cannot be read from its file");
}

#[tokio::test]
async fn no_failure_has_a_secret_in_it() {
    let world = World::new().await;
    let key = world.github.key().trim_end().to_owned();
    world.github.fail(move |asked| {
        let bearer = asked.header("authorization")?.strip_prefix("Bearer ")?.to_owned();
        let words = format!("Refused {bearer} (eyJhbGciOi.eyJpYXQiOjE.c2lnbmVk), {key} ghp_{}\nand no more", "z".repeat(36));
        let body = serde_json::json!({ "message": words }).to_string();
        asked.path.ends_with("/heads/main").then(|| Reply::Answer { status: 422, headers: vec![], body: body.into() })
    });
    let error = world.repository.main().await.err().unwrap();
    assert_eq!(error.to_string(), "status 422 Refused [token] ([token]), [key] [token] and no more");
}

#[tokio::test]
async fn only_an_rsa_key_is_a_key() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("key.pem");
    let opens = || {
        let settings = AppSettings { app: APP.into(), key_file: file.clone(), url: "https://api.github.com".parse().unwrap(), owner: "owner".into(), name: "ideas".into() };
        Repository::new(settings, Net::new(Parts::default()).unwrap(), Clock::new()).map(drop).map_err(|error| error.to_string())
    };
    assert_eq!(opens(), Err("ENOENT".into()));
    let curve = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).and_then(|pair| pair.to_pkcs8v1()).unwrap();
    for other in ["hunter2".to_owned(), format!("-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n", STANDARD.encode(curve))] {
        std::fs::write(&file, other).unwrap();
        assert_eq!(opens(), Err("not a key".into()));
    }
}

#[tokio::test]
async fn an_app_whose_rights_were_taken_is_known_to_have_none() {
    let world = World::new().await;
    assert_eq!(world.repository.standing().await.map(|standing| standing.can_write), Ok(true));
    world.github.may_write(false);
    world.github.end_tokens();
    assert_eq!(world.repository.standing().await.map(|standing| standing.can_write), Ok(false));
}
