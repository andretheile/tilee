//! The ready server's image as a release publishes it. It gets Docker's socket, and with it the whole computer, so it is
//! started under a name of its own here, which only an image gets whose signature is good (docs/running-a-server.md, "Official
//! builds").

use std::fmt;

use anyhow::{Context as _, Result, bail};

use crate::computer::{Docker, said};
use crate::own_place::{VERSION, is_newer};

/// Where a release publishes it (docker/server.Dockerfile).
pub(crate) const PUBLISHED: &str = "ghcr.io/andretheile/tilee-server:latest";
/// What a checked one is called on this computer.
pub(crate) const CHECKED: &str = "tilee-server:checked";
/// Sigstore's program that checks it, the one of scripts/official-build.
const COSIGN: &str = "ghcr.io/sigstore/cosign/cosign@sha256:14c59b6bf8c81a92558aef3628978860e0ca4997797cff8d1bb363d61266134d";
const ISSUER: &str = "https://token.actions.githubusercontent.com";
/// Who has to have signed it: this workflow, when it ran for the tag of the image's version.
const SIGNER: &str = "https://github.com/andretheile/tilee/.github/workflows/release.yml@refs/tags/v";

/// Why an image that is here now is not started.
#[derive(Debug)]
pub(crate) struct Unsigned;

impl fmt::Display for Unsigned {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        to.write_str("no good signature")
    }
}

/// Fetches the newest one and names it `CHECKED`, unless its signature is missing or could not be checked.
pub(crate) async fn fetch(docker: &Docker) -> Result<()> {
    let pulled = said(&mut docker.command(&["pull", PUBLISHED])).await?;
    let digest = pulled.lines().find_map(digest).with_context(|| format!("Docker did not say which image {PUBLISHED} is"))?;
    // By its checksum from here on, whatever that name leads to meanwhile.
    let image = format!("{}@{digest}", PUBLISHED.trim_end_matches(":latest"));
    said(&mut docker.command(&["pull", "--quiet", &image])).await?;
    check(docker, &image).await.context(Unsigned)?;
    said(&mut docker.command(&["tag", &image, CHECKED])).await.map(drop)
}

/// Whether this image, which is here, is a release's and no older than this program.
pub(crate) async fn is_recent(docker: &Docker, image: &str) -> bool {
    version_of(docker, image).await.is_ok_and(|version| !is_newer(VERSION, &version))
}

/// The version that an image names, which only a release's does.
async fn version_of(docker: &Docker, image: &str) -> Result<String> {
    let version = said(&mut docker.command(&["image", "inspect", "--format", r#"{{with .Config.Labels}}{{index . "org.opencontainers.image.version"}}{{end}}"#, image])).await?;
    let version = version.trim();
    if !is_version(version) {
        bail!("{image} does not name its version");
    }
    Ok(version.to_owned())
}

async fn check(docker: &Docker, image: &str) -> Result<()> {
    let version = &*version_of(docker, image).await?;
    // A release puts its images up before this program. So an older one was put in place of the newest.
    if is_newer(VERSION, version) {
        bail!("{image} is {version}, older than this program");
    }
    let signer = format!("{SIGNER}{version}");
    let contained = ["run", "--rm", "--read-only", "--tmpfs", "/tmp", "--env", "HOME=/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", COSIGN];
    let asks = ["verify-attestation", "--type", "slsaprovenance1", "--certificate-oidc-issuer", ISSUER, "--certificate-identity", &signer, image];
    said(&mut docker.command(&[&contained[..], &asks].concat())).await.map(drop)
}

/// The checksum that Docker names at the end of a download.
fn digest(line: &str) -> Option<&str> {
    let digest = line.trim_end().strip_prefix("Digest: ")?;
    let sum = digest.strip_prefix("sha256:")?;
    (sum.len() == 64 && sum.bytes().all(|digit| matches!(digit, b'0'..=b'9' | b'a'..=b'f'))).then_some(digest)
}

/// `latest` is never a try of a release.
fn is_version(version: &str) -> bool {
    let numbers: Vec<&str> = version.split('.').collect();
    numbers.len() == 3 && numbers.iter().all(|number| !number.is_empty() && number.len() < 9 && number.bytes().all(|digit| digit.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_checked_as_a_server_checks_its_updates() {
        let script = include_str!("../../../scripts/official-build");
        assert!(script.contains(&format!("COSIGN_IMAGE=\"{COSIGN}\"")), "scripts/official-build has another cosign");
        for same in [ISSUER, "verify-attestation --type slsaprovenance1", "/.github/workflows/release.yml@refs/tags/v"] {
            assert!(script.contains(same), "{same}");
        }
    }

    #[test]
    fn only_a_release_has_a_version_and_only_a_checksum_is_one() {
        assert!(is_version("0.6.16"));
        for other in ["", "0.6", "sha-1234567890ab", "0.6.16-rc.1", "0.6.16\n0", "../0.6.1", "0..1"] {
            assert!(!is_version(other), "{other:?}");
        }
        let sum = format!("sha256:{}", "0a".repeat(32));
        assert_eq!(digest(&format!("Digest: {sum}\r")), Some(&*sum));
        for other in ["Digest: sha256:0a", "sha256:0a", &format!("Digest: {sum}0"), &format!("Status: {sum}")] {
            assert_eq!(digest(other), None, "{other}");
        }
    }
}
