//! What the programs of a project get in their environment.
//!
//! It comes in three layers, and of two that have the same name the later one counts: the project's settings, which are the
//! person's; what every program of the workspace gets, with the secrets that a script declares; and the project's place,
//! which is here.

use std::collections::BTreeMap;
use std::path::PathBuf;

use super::proxy;
use super::room::Room;
use tilee_rules::projects::agreed::Project;

/// Where the programs of the image are.
pub const SEARCH_PATH: &str = "/usr/local/bin:/usr/bin:/bin";

type Env = BTreeMap<String, String>;

/// What a script or a job of a tile gets that names the project. `every`: what every program of the workspace gets.
/// `authority`: a test's, which signed what stands in for the hosts out there.
pub fn for_scripts(project: &Project, room: &Room, every: &Env, authority: Option<&str>) -> Env {
    let folder = room.folder();
    let has = |name: &str| every.get(name).filter(|value| !value.is_empty());
    let options = has("PGOPTIONS").map(|options| format!("{options} ")).unwrap_or_default();
    let mut env = own(project, room, has("PATH").map_or(SEARCH_PATH, String::as_str));
    env.insert("PGOPTIONS".to_owned(), format!("{options}{}", its_tables(project)));
    for (name, inner) in [("HOME", "home"), ("TMPDIR", "tmp")] {
        env.insert(name.to_owned(), folder.join(inner).display().to_string());
    }
    let proxy = proxy::address(room.slot());
    for name in ["HTTPS_PROXY", "HTTP_PROXY"] {
        env.extend([name.to_owned(), name.to_ascii_lowercase()].map(|name| (name, proxy.clone())));
    }
    env.extend(["NO_PROXY", "no_proxy"].map(|name| (name.to_owned(), String::new())));
    env.insert("NODE_USE_ENV_PROXY".to_owned(), "1".to_owned());
    if let Some(authority) = authority {
        env.extend(["SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE"].map(|name| (name.to_owned(), authority.to_owned())));
    }
    env
}

/// What one of its commands gets when an assistant calls it. It reads the project's tables and changes none, and has
/// neither the project's home nor its settings, and no way out.
pub fn for_commands(project: &Project, room: &Room, every: &Env, time_zone: &str) -> Env {
    let mut env = own(project, room, SEARCH_PATH);
    env.extend(["PGHOST", "PGDATABASE", "PGREQUIREPEER"].iter().filter_map(|name| Some(((*name).to_owned(), every.get(*name)?.clone()))));
    env.insert("PGOPTIONS".to_owned(), format!("{} -c default_transaction_read_only=on", its_tables(project)));
    env.insert("LANG".to_owned(), "C.UTF-8".to_owned());
    env.insert("BOARD_TIME_ZONE".to_owned(), time_zone.to_owned());
    env
}

/// What every program of it gets. The programs of its environment come first on the search path.
fn own(project: &Project, room: &Room, path: &str) -> Env {
    let env = room.folder().join("env");
    let (mut variables, mut programs) = (vec![("PROJECT_NAME", project.name.to_string()), ("PROJECT_SCHEMA", project.name.to_string())], vec![env.join("bin")]);
    variables.push(("PROJECT_ENV", env.display().to_string()));
    if project.repository().is_some() {
        let repo = checkout(room);
        variables.extend(["PROJECT_DIR", "PYTHONPATH"].map(|name| (name, repo.display().to_string())));
        programs.extend([repo.join("node_modules/.bin"), repo.join("bin")]);
    }
    let programs: String = programs.iter().map(|folder| format!("{}:", folder.display())).collect();
    variables.push(("PATH", programs + path));
    variables.into_iter().map(|(name, value)| (name.to_owned(), value)).collect()
}

/// Where the files of a repository are.
pub fn checkout(room: &Room) -> PathBuf {
    room.folder().join("repo")
}

/// The option by which its programs find the tables of its own schema, and no others.
fn its_tables(project: &Project) -> String {
    format!("-c search_path={}", project.name)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::agreed::tests::{agreed, packages, repository};
    use super::super::room::tests::room;
    use super::*;

    #[tokio::test]
    async fn a_program_finds_its_own_things_and_the_way_out() {
        let agreed = agreed(json!([packages("coach", "1.0"), repository("own", 'c')]));
        let every =
            Env::from([("PATH", "/shims:/usr/bin"), ("PGOPTIONS", "-c a=b"), ("PGHOST", "/run/board/db"), ("HUB", "x")].map(|(name, value)| (name.to_owned(), value.to_owned())));
        let room = room(2).await;
        assert_eq!(
            json!(for_scripts(&agreed.projects["own"], &room, &every, None)),
            json!({
                "HOME": "/var/lib/board/projects/project2/home", "HTTPS_PROXY": "http://127.0.0.1:4602", "HTTP_PROXY": "http://127.0.0.1:4602",
                "NODE_USE_ENV_PROXY": "1", "NO_PROXY": "", "PATH": "/var/lib/board/projects/project2/env/bin:/var/lib/board/projects/project2/repo/node_modules/.bin:/var/lib/board/projects/project2/repo/bin:/shims:/usr/bin",
                "PGOPTIONS": "-c a=b -c search_path=own", "PROJECT_DIR": "/var/lib/board/projects/project2/repo", "PROJECT_ENV": "/var/lib/board/projects/project2/env",
                "PROJECT_NAME": "own", "PROJECT_SCHEMA": "own", "PYTHONPATH": "/var/lib/board/projects/project2/repo", "TMPDIR": "/var/lib/board/projects/project2/tmp",
                "http_proxy": "http://127.0.0.1:4602", "https_proxy": "http://127.0.0.1:4602", "no_proxy": "",
            })
        );
        assert_eq!(for_scripts(&agreed.projects["coach"], &room, &every, Some("/ca.pem"))["NODE_EXTRA_CA_CERTS"], "/ca.pem");
        assert_eq!(
            json!(for_commands(&agreed.projects["coach"], &room, &every, "Europe/Berlin")),
            json!({
                "BOARD_TIME_ZONE": "Europe/Berlin", "LANG": "C.UTF-8", "PATH": "/var/lib/board/projects/project2/env/bin:/usr/local/bin:/usr/bin:/bin", "PGHOST": "/run/board/db",
                "PGOPTIONS": "-c search_path=coach -c default_transaction_read_only=on", "PROJECT_ENV": "/var/lib/board/projects/project2/env", "PROJECT_NAME": "coach", "PROJECT_SCHEMA": "coach",
            })
        );
    }
}
