//! The container that somebody starts. It makes the volume "tilee", for the release's files and `.env`, and starts itself once
//! more, on the machine's network and with that volume at the very path that it has on the machine. So the scripts and compose
//! files there do their work as in a checkout: a file that they mount into a container by its path is there for Docker too, and
//! the machine's routes can be read.

use std::io::{IsTerminal as _, stdin, stdout};
use std::os::unix::process::CommandExt as _;

use crate::program::Program;
use crate::server::{Server, VOLUME};
use crate::talk::{Done, Talk, stop, words};

/// The oldest Docker that will do.
const DOCKER: u32 = 26;

/// What is handed on as it was given to this container.
const HANDED_ON: [&str; 10] = [
    "TILEE_LANGUAGE",
    "TILEE_IMAGES",
    "TILEE_TALK",
    "TILEE_ADDRESS",
    "TILEE_NAME",
    "TILEE_BRINGS_AI",
    "TILEE_PERSON",
    "TILEE_DOCKER_STARTS",
    "TILEE_OWN_LINUX",
    "OFFICIAL_BUILD_REPOSITORY",
];

/// Starts the container that works, if this machine's Docker will do.
pub async fn first(server: &Server, talk: &Talk, words: &[&str]) -> Done {
    needs_docker(talk).await?;
    if let ["backup", folder, ..] = words
        && !folder.is_empty()
        && !folder.starts_with('/')
    {
        return stop(words!(
            "A folder for backups needs its full path on this computer, such as /srv/backups.",
            "Ein Ordner für Sicherungen braucht seinen ganzen Pfad auf diesem Rechner, etwa /srv/backups."
        ));
    }
    match Program::docker(&["volume", "inspect", "-f", "{{index .Labels \"board.role\"}}", VOLUME]).says().await.as_deref() {
        Ok("server") => {}
        Ok(_) => {
            return stop(words!(
                "A Docker volume called {VOLUME} already exists and belongs to something else. Nothing was changed.",
                "Ein Docker-Volume namens {VOLUME} gibt es schon, und es gehört zu etwas anderem. Es wurde nichts geändert."
            ));
        }
        Err(_) => Program::docker(&["volume", "create", "--label", "board.role=server", VOLUME]).ends().await?,
    }
    let own = own_container();
    let of_own = async |what: &str| Program::docker(&["container", "inspect", "-f", what, &own]).says().await;
    let socket = of_own("{{range .Mounts}}{{if eq .Destination \"/var/run/docker.sock\"}}{{.Source}}{{end}}{{end}}").await.ok().filter(|socket| !socket.is_empty());
    let image = if words.first() == Some(&"update") && server.repository.is_some() { server.fetches_newest(talk).await? } else { of_own("{{.Image}}").await? };
    again(socket.as_deref().unwrap_or("/var/run/docker.sock"), &image, words).await
}

async fn needs_docker(talk: &Talk) -> Done {
    let version = match Program::docker(&["version", "--format", "{{.Server.Version}}"]).says_or_why().await {
        Ok(version) => version,
        Err(said) => {
            talk.shows(&said);
            return stop(words!(
                "Docker on this computer can't be reached. Start this as the guide says, with -v /var/run/docker.sock:/var/run/docker.sock. Your account also has to be allowed to use Docker.",
                "Docker ist auf diesem Rechner nicht erreichbar. Starte das hier wie in der Anleitung, mit -v /var/run/docker.sock:/var/run/docker.sock. Außerdem muss dein Konto Docker benutzen dürfen."
            ));
        }
    };
    if version.split('.').next().and_then(|major| major.parse().ok()).is_some_and(|major: u32| major < DOCKER) {
        return stop(words!(
            "Tilee needs Docker {DOCKER} or later. This computer has {version}. Update Docker first: https://docs.docker.com/engine/install/",
            "Tilee braucht Docker {DOCKER} oder neuer. Dieser Rechner hat {version}. Aktualisiere zuerst Docker: https://docs.docker.com/engine/install/"
        ));
    }
    let says = async |what: &str| Program::docker(&["info", "--format", what]).says().await;
    if says("{{.OSType}}").await? != "linux" {
        return stop(words!("Docker runs Windows containers here. Switch it to Linux containers.", "Docker führt hier Windows-Container aus. Stelle es auf Linux-Container um."));
    }
    if says("{{.MemoryLimit}}").await? != "true" {
        return stop(words!(
            "Docker can't limit the memory of a container on this computer, and Tilee needs that. On a Raspberry Pi, add cgroup_enable=memory at the end of the line in /boot/firmware/cmdline.txt. Then restart it.",
            "Docker kann auf diesem Rechner den Speicher eines Containers nicht begrenzen, und das braucht Tilee. Auf einem Raspberry Pi hängst du cgroup_enable=memory ans Ende der Zeile in /boot/firmware/cmdline.txt. Starte ihn dann neu."
        ));
    }
    Ok(())
}

/// What this container is: its id, as Docker mounts its own files into it, or else its name in the network, which is the same
/// unless somebody gave it another.
fn own_container() -> String {
    let mounts = std::fs::read_to_string("/proc/self/mountinfo").unwrap_or_default();
    let id = mounts
        .split("/containers/")
        .skip(1)
        .find_map(|rest| rest.split_once("/hostname ").map(|(id, _)| id).filter(|id| id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit())));
    id.map_or_else(|| rustix::system::uname().nodename().to_string_lossy().into_owned(), str::to_owned)
}

/// Starts this image as the container that works. It takes the place of this program, so this only comes back with a fault.
pub async fn again(socket: &str, image: &str, words: &[&str]) -> Done {
    let folder = Program::docker(&["volume", "inspect", "-f", "{{.Mountpoint}}", VOLUME]).says().await?;
    let mut run = std::process::Command::new("docker");
    run.args(["run", "--rm", "--init", "--interactive"]);
    if stdin().is_terminal() && stdout().is_terminal() {
        run.arg("--tty");
    }
    run.args(["--pull", "never", "--network", "host", "--label", "board.role=server", "--log-driver", "none"]);
    run.args(["--volume", &format!("{socket}:/var/run/docker.sock"), "--volume", &format!("{VOLUME}:/tilee"), "--volume", &format!("{folder}:{folder}")]);
    // A backup's folder too is at the path that it has on the machine.
    if let ["backup", to, ..] = words
        && !to.is_empty()
    {
        run.args(["--volume", &format!("{to}:{to}")]);
    }
    for name in HANDED_ON {
        if let Ok(value) = std::env::var(name) {
            run.args(["--env", &format!("{name}={value}")]);
        }
    }
    let term = std::env::var("TERM").unwrap_or_else(|_| "xterm".to_owned());
    run.args(["--env", &format!("TILEE_FOLDER={folder}"), "--env", &format!("TILEE_IMAGE={image}"), "--env", &format!("BOARD_DOCKER_SOCKET={socket}")]);
    run.args(["--env", "BOARD_HOST_NETWORK=1", "--env", &format!("TERM={term}"), image]).args(words);
    Err(run.exec().into())
}
