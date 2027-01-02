//! The gallery's app at GitHub, through which this server proposes tiles to the product's gallery. Without it nothing is
//! shared with everyone.

use tilee_kit::Clock;
use tilee_kit::settings::{Env, Wrong};
use tilee_net::{AppSettings, Net, NoKey, Repository, Url};
use tilee_rules::text::first_units;

const APP: &str = "GALLERY_APP_ID";
const KEY_FILE: &str = "GALLERY_APP_KEY_FILE";
const REPOSITORY: &str = "GALLERY_PROPOSE_REPOSITORY";
const ADDRESS: &str = "GALLERY_API_URL";
/// Where somebody may have put a key or a token, which is never in the environment.
const SECRETS: [&str; 3] = ["GALLERY_APP_KEY", "GALLERY_TOKEN", "GITHUB_TOKEN"];

const GITHUB: &str = "https://api.github.com";
/// The repository of the product's own gallery.
const OURS: &str = "andretheile/tilee-gallery";
const MANUAL: &str = "(docs/running-a-server.md, \"Proposing tiles to the gallery\")";

/// The repository that this server proposes to.
pub fn open(env: &Env, net: &Net, clock: &Clock) -> Result<Option<Repository>, Wrong> {
    let Some(settings) = read(env)? else { return Ok(None) };
    let key_file = settings.key_file.display().to_string();
    let repository = Repository::new(settings, net.clone(), clock.clone()).map_err(|why: NoKey| {
        let holds = "it holds the gallery App's private key, gallery-app-key.pem, and must be readable by the user the hub runs as";
        Wrong(format!("{KEY_FILE} {key_file} cannot be read by the hub's user or holds no RSA private key ({why}): {holds} {MANUAL}"))
    })?;
    Ok(Some(repository))
}

/// What the operator said of the app, if they set it up.
pub fn read(env: &Env) -> Result<Option<AppSettings>, Wrong> {
    if let Some(name) = SECRETS.into_iter().find(|name| env.get(name).is_some()) {
        return Err(Wrong(format!("{name} is set: the gallery App's key is never in the environment. Put it into gallery-app-key.pem beside the compose files {MANUAL}")));
    }
    let (app, key_file) = match (env.get(APP), env.get(KEY_FILE)) {
        (Some(app), Some(key_file)) => (app, key_file),
        (None, None) if env.get(REPOSITORY).is_some() => {
            return Err(Wrong(format!("{REPOSITORY} is set without the gallery App: the hub proposes tiles only through its App (compose/gallery.yaml)")));
        }
        (None, None) => return Ok(None),
        (None, Some(_)) => return Err(Wrong(format!("{KEY_FILE} is set and {APP} is not: with compose/gallery.yaml, .env names the App's id {MANUAL}"))),
        (Some(_), None) => {
            let mounted = "the App's private key is mounted by compose/gallery.yaml, which COMPOSE_FILE names";
            return Err(Wrong(format!("{APP} is set and {KEY_FILE} is not: {mounted} {MANUAL}")));
        }
    };
    if app.len() > 16 || app.starts_with('0') || !app.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(Wrong(format!("{APP} must be the App's id, a number, got \"{}\"", first_units(app, 40))));
    }
    let named = env.get(REPOSITORY).unwrap_or(OURS);
    let (owner, name) =
        repository(named).ok_or_else(|| Wrong(format!("{REPOSITORY} must be <owner>/<name> of a repository at the gallery's host, got \"{}\"", first_units(named, 200))))?;
    let url = address(env.get(ADDRESS).unwrap_or(GITHUB))?;
    Ok(Some(AppSettings { app: app.into(), key_file: key_file.into(), url, owner: owner.into(), name: name.into() }))
}

fn repository(named: &str) -> Option<(&str, &str)> {
    let (owner, name) = named.split_once('/')?;
    let is_owner = (1..=39).contains(&owner.len()) && !owner.starts_with('-') && owner.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
    let is_name = (1..=100).contains(&name.len()) && !matches!(name, "." | "..") && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'));
    (is_owner && is_name).then_some((owner, name))
}

/// GitHub's own address, or that of a stand-in on this machine: no setting sends the key anywhere else.
fn address(raw: &str) -> Result<Url, Wrong> {
    let is_here = |url: &Url| {
        let is_plain = url.path() == "/" && url.query().is_none() && url.username().is_empty() && url.password().is_none();
        url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) && is_plain
    };
    let is_theirs = |url: &Url| url.origin().ascii_serialization() == GITHUB;
    let url = Url::parse(raw).ok().filter(|url| is_theirs(url) || is_here(url));
    url.ok_or_else(|| Wrong(format!("{ADDRESS} must be {GITHUB}, or a stand-in on this machine for tests, got \"{}\"", first_units(raw, 200))))
}

#[cfg(test)]
mod tests {
    use tilee_net::Parts;
    use tilee_stand_ins::{APP as ID, GitHubStandIn};

    use super::*;

    const NO: &str = "";

    #[tokio::test]
    async fn the_app_is_set_up_with_its_number_and_the_file_of_its_key() {
        let net = Net::new(Parts::default()).unwrap();
        let folder = tempfile::tempdir().unwrap();
        let (key, none) = (folder.path().join("key.pem"), folder.path().join("none.pem"));
        std::fs::write(&key, GitHubStandIn::start(&[]).await.key()).unwrap();
        std::fs::write(&none, "hunter2-secret-words\n").unwrap();
        let (key, none) = (key.to_str().unwrap(), none.to_str().unwrap());
        let of = |all: &[(&str, &str)]| {
            let env: Env = all.iter().copied().collect();
            open(&env, &net, &Clock::new()).map(|found| found.map(|repository| repository.path())).map_err(|Wrong(why)| why)
        };
        let with = |name, value| of(&[(APP, ID), (KEY_FILE, key), (name, value)]);

        assert_eq!(of(&[]), Ok(None));
        assert_eq!(with(REPOSITORY, NO), Ok(Some(OURS.into())));
        assert_eq!(with(REPOSITORY, "someone/ideas.test"), Ok(Some("someone/ideas.test".into())));
        for address in ["https://api.github.com/", "http://127.0.0.1:5999", "http://[::1]:5999", "http://localhost"] {
            assert!(with(ADDRESS, address).is_ok(), "{address}");
        }
        for (settings, why) in [
            (vec![("GITHUB_TOKEN", "x")], "GITHUB_TOKEN is set: the gallery App's key is never in the environment."),
            (vec![(REPOSITORY, "a/b")], "GALLERY_PROPOSE_REPOSITORY is set without the gallery App"),
            (vec![(KEY_FILE, key)], "GALLERY_APP_KEY_FILE is set and GALLERY_APP_ID is not"),
            (vec![(APP, ID)], "GALLERY_APP_ID is set and GALLERY_APP_KEY_FILE is not"),
            (vec![(APP, "01"), (KEY_FILE, key)], "GALLERY_APP_ID must be the App's id, a number, got \"01\""),
            (vec![(APP, ID), (KEY_FILE, none)], "or holds no RSA private key (not a key): it holds"),
            (vec![(APP, ID), (KEY_FILE, "/nowhere")], "GALLERY_APP_KEY_FILE /nowhere cannot be read by the hub's user or holds no RSA private key (ENOENT)"),
        ] {
            let said = of(&settings).unwrap_err();
            assert!(said.contains(why) && !said.contains("hunter2"), "{said}");
        }
        for name in ["ideas", "-a/b", "a/..", "a/b/c", "a b/c"] {
            assert_eq!(with(REPOSITORY, name), Err(format!("GALLERY_PROPOSE_REPOSITORY must be <owner>/<name> of a repository at the gallery's host, got \"{name}\"")));
        }
        for address in ["https://example.org", "http://example.org", "http://127.0.0.1/api", "http://me@127.0.0.1", "http://127.0.0.1/?a", "x"] {
            let why = format!("GALLERY_API_URL must be https://api.github.com, or a stand-in on this machine for tests, got \"{address}\"");
            assert_eq!(with(ADDRESS, address), Err(why));
        }
    }
}
