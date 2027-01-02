//! What this server says of its own build to another one that asks which release it runs (`docs/running-a-server.md`, "Official
//! builds"). It is its own word: a changed hub could say the same. So it shows the build of an honest server, and proves
//! nothing about a dishonest one.
//!
//! Three things tell it. The image has the release that it was built for (`BUILD_RELEASE`) and the repository that it was
//! built from (`BUILD_SOURCE`). No image can hold its own checksum, so `scripts/up`, which starts the container, hands in the
//! name and the checksum under which it was fetched (`HUB_IMAGE`).

use std::sync::LazyLock;

use regex::Regex;
use tilee_kit::settings::{Env, Wrong};
use tilee_servers::{Build, Changed};

/// Where Tilee is from.
pub(super) const SOURCE: &str = "https://github.com/andretheile/tilee";
/// Where the hub's image of the official builds is published.
const OFFICIAL_IMAGE: &str = "ghcr.io/andretheile/tilee-hub";

static RELEASE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?$").expect("it is a pattern"));
static IMAGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([a-z0-9.-]+(?:/[a-z0-9._-]+)+)@(sha256:[0-9a-f]{64})$").expect("it is a pattern"));

/// `None` when it cannot tell, as for a hub that was built from source on its server.
pub(super) fn own(env: &Env) -> Result<Option<Build>, Wrong> {
    let (source, release, image) = (env.get("BUILD_SOURCE"), env.get("BUILD_RELEASE"), env.get("HUB_IMAGE"));
    if let Some(release) = release.filter(|release| !RELEASE.is_match(release)) {
        return Err(Wrong(format!("BUILD_RELEASE must be a version tag such as v0.6.0, got \"{release:.80}\"")));
    }
    let image = match image {
        None => None,
        Some(image) => {
            let wrong = || {
                Wrong(format!(
                    "HUB_IMAGE must be an image with its checksum (<name>@sha256:<64 hexadecimal digits>), got \"{image:.200}\"; scripts/up sets it, leave it out of .env"
                ))
            };
            let (_, [name, checksum]) = IMAGE.captures(image).ok_or_else(wrong)?.extract();
            (name == OFFICIAL_IMAGE).then_some(checksum)
        }
    };
    Ok(match (source, release, image) {
        (Some(source), ..) if source != SOURCE => Some(Build::Changed(Changed::Changed)),
        (Some(_), Some(release), Some(image)) => Some(Build::Release { release: release.to_owned(), image: image.to_owned() }),
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHECKSUM: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    /// What a hub says whose environment is that of an official one but for these.
    fn says(other: &[(&str, &str)]) -> Result<Option<Build>, String> {
        let image = format!("{OFFICIAL_IMAGE}@{CHECKSUM}");
        let env = [("BUILD_RELEASE", "v0.6.0"), ("BUILD_SOURCE", SOURCE), ("HUB_IMAGE", &image)];
        own(&env.iter().chain(other).copied().collect()).map_err(|Wrong(why)| why)
    }

    fn release(release: &str) -> Option<Build> {
        Some(Build::Release { release: release.to_owned(), image: CHECKSUM.to_owned() })
    }

    #[test]
    fn names_the_release_and_the_checksum_of_a_published_image() {
        assert_eq!(says(&[]), Ok(release("v0.6.0")));
        assert_eq!(says(&[("BUILD_RELEASE", "v0.7.0-rc.1")]), Ok(release("v0.7.0-rc.1")));
    }

    #[test]
    fn says_nothing_when_it_cannot_tell() {
        for name in ["BUILD_RELEASE", "BUILD_SOURCE", "HUB_IMAGE"] {
            assert_eq!(says(&[(name, "")]), Ok(None), "{name}");
        }
        for name in ["ghcr.io/mallory/tilee-hub", "ghcr.io/andretheile/tilee-workspace"] {
            assert_eq!(says(&[("HUB_IMAGE", &format!("{name}@{CHECKSUM}"))]), Ok(None), "{name}");
        }
    }

    #[test]
    fn says_that_it_is_changed_when_it_is_from_another_repository() {
        let changed = Ok(Some(Build::Changed(Changed::Changed)));
        assert_eq!(says(&[("BUILD_SOURCE", "https://github.com/ann/tilee")]), changed);
        assert_eq!(says(&[("BUILD_SOURCE", "https://git.example.org/ann/tilee"), ("BUILD_RELEASE", ""), ("HUB_IMAGE", "")]), changed);
    }

    #[test]
    fn what_has_another_form_is_refused_by_its_name() {
        assert!(says(&[("BUILD_RELEASE", "latest")]).unwrap_err().starts_with("BUILD_RELEASE must be a version tag"));
        for image in ["ghcr.io/andretheile/tilee-hub:0.6.0", "ghcr.io/andretheile/tilee-hub@sha256:aaaa", CHECKSUM] {
            assert!(says(&[("HUB_IMAGE", image)]).unwrap_err().starts_with("HUB_IMAGE must be an image with its checksum"), "{image}");
        }
    }
}
