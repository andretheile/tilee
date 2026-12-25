//! The Python packages of a tile at a connector: an environment of its own, with exactly what its `requirements.txt` names.
//!
//! It is made as a user that reaches the internet and nothing at home. Only packages that are ready to be used are
//! installed: building one from its source would run its code.

use std::fmt::Display;
use std::fs;
use std::path::Path;
use std::time::Duration;

use tilee_disk::remove;
use tilee_rules::text::{last_units, trim};
use tilee_workspace::projects::Requirements;
use tokio::time::timeout;

use crate::users::{Command, Output, User, Users};

const PYTHON: &str = "/usr/bin/python3";
const MAKING: Duration = Duration::from_secs(2 * 60);
const INSTALLING: Duration = Duration::from_secs(10 * 60);
/// What names the packages that are in it, once they all are, and what named them until then.
const HOLDS: &str = ".board-requirements";
const IS_TO_HOLD: &str = ".board-requirements.new";
/// So much of what a program says is wrong goes to the person: its end.
const SAID: usize = 300;

/// Makes the environment that a tile's `requirements` name, unless it is there already.
pub async fn install(users: &Users, environment: &Path, requirements: &str) -> Result<(), String> {
    let packages = read(requirements)?;
    let (holds, is_to_hold) = (environment.join(HOLDS), environment.join(IS_TO_HOLD));
    if fs::read_to_string(&holds).is_ok_and(|held| held == packages) {
        return Ok(());
    }
    let not_made = |why: &dyn Display| format!("the environment could not be made: {why}");
    // Until it is whole again it names nothing.
    remove(&holds).map_err(|error| not_made(&error))?;
    let (path, list) = (environment.to_string_lossy(), is_to_hold.to_string_lossy());
    run(users, PYTHON, &["-I", "-m", "venv", "--clear", &path], MAKING).await.map_err(|why| not_made(&why))?;
    fs::write(&is_to_hold, &packages).map_err(|error| not_made(&error))?;
    let pip = ["-I", "-m", "pip", "install", "--only-binary=:all:", "--no-cache-dir", "--disable-pip-version-check", "--no-input", "-r", &list];
    let installed = run(users, &format!("{path}/bin/python"), &pip, INSTALLING).await;
    installed.map_err(|why| format!("pip could not install requirements.txt from wheels: {why}"))?;
    fs::rename(is_to_hold, holds).map_err(|error| not_made(&error))
}

/// What pip is given: packages, each at its exact version.
fn read(requirements: &str) -> Result<String, String> {
    Requirements::read(requirements).and_then(|packages| packages.written()).map_err(|refusal| match requirements.lines().position(|line| Requirements::read(line).is_err()) {
        Some(line) => format!(
            "requirements.txt, line {}: at a connector each line names one package at an exact version, such as \"requests==2.32.3\" (no other option, link or path)",
            line + 1
        ),
        None => format!("requirements.txt: {}", refusal.message),
    })
}

async fn run(users: &Users, program: &str, args: &[&str], within: Duration) -> Result<(), String> {
    let env = [("PATH", "/usr/local/bin:/usr/bin:/bin"), ("LANG", "C.UTF-8"), ("HOME", "/tmp")];
    let command = Command {
        program: program.to_owned(),
        args: args.iter().map(|&arg| arg.to_owned()).collect(),
        env: env.map(|(name, value)| (name.to_owned(), value.to_owned())).into(),
        folder: "/".into(),
    };
    let Output { exit, out, errors } = match timeout(within, users.run(User::Work, command, Vec::new())).await {
        Ok(ran) => ran.map_err(|refusal| refusal.to_string())?,
        Err(_) => return Err(format!("it took more than {} minutes", within.as_secs() / 60)),
    };
    if exit == 0 {
        return Ok(());
    }
    let said = if trim(&errors).is_empty() { String::from_utf8_lossy(&out).into_owned() } else { errors };
    Err(last_units(trim(&said), SAID).to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_package_is_named_with_its_version() {
        let hash = format!("--hash=sha256:{}", "a".repeat(64));
        let good = format!("# what it speaks with\nidna==3.7 \\\n  {hash}\n\nrich[jupyter]==13.7.1 ; python_version >= \"3.10\" {hash} # it shows\n");
        assert_eq!(read(&good).unwrap(), format!("idna==3.7 {hash}\nrich[jupyter]==13.7.1 ; python_version >= \"3.10\" {hash}\n"));
        for wrong in ["requests", "requests>=2", "-r other.txt", "--index-url https://x", "./x.whl", "x @ https://x/x.whl", "git+https://x/x", "a==1 --pre"] {
            let said = read(&format!("idna==3.7\n{wrong}\n")).unwrap_err();
            assert!(said.starts_with("requirements.txt, line 2: at a connector each line names one package at an exact version"), "{wrong}: {said}");
        }
        assert!(read(&format!("idna==3.7 {hash}\nrich==13.7.1\n")).unwrap_err().starts_with("requirements.txt: some packages carry a hash"));
    }

    #[tokio::test]
    async fn an_environment_is_made_once_for_the_same_packages() {
        let folder = tempfile::tempdir().unwrap();
        let environment = folder.path().join("venvs/lamp");
        let users = Users::together();
        // Nothing has to be fetched for these.
        install(&users, &environment, "# none yet\n").await.unwrap();
        std::fs::write(environment.join("left"), "").unwrap();
        install(&users, &environment, "\n# none, still\n").await.unwrap();
        assert!(environment.join("bin/python").exists() && environment.join("left").exists());
        let gone = "tilee-has-no-such-package==0.0.1 ; python_version < \"3\"\n";
        install(&users, &environment, gone).await.unwrap();
        assert!(!environment.join("left").exists());
    }
}
