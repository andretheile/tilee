//! Who may take part, and how much a server may say. The rule is open so that everyone can read what
//! they are held to.
//!
//! It decides by what a server says of its own build, which a dishonest one can make up. So nothing but
//! the amounts below hangs on it: what a server gets is decided by what people shared with its people.

use serde::{Deserialize, Deserializer, Serialize};

use crate::Millis;

/// An official release counts as one for this long. A server that nobody updates becomes an unproven one.
const RELEASE_COUNTS_FOR: Millis = 365 * 24 * 60 * 60 * 1000;

/// What a server says of the build it runs. One that cannot tell says nothing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Build {
    /// A published image, by its release and its digest.
    Release { release: String, image: String },
    /// Somebody's own build of a changed Tilee.
    Changed(Changed),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Changed {
    Changed,
}

/// What this server does not understand of another one's build proves nothing, and is no reason to refuse its card.
pub fn build_or_none<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Build>, D::Error> {
    let said = serde_json::Value::deserialize(from)?;
    Ok(serde_json::from_value(said).ok())
}

/// The list of official releases, `releases.json` of the newest one.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Releases {
    releases: Vec<Release>,
}

#[derive(Clone, Debug, Deserialize)]
struct Release {
    release: String,
    /// `2026-12-24T10:12:00Z`
    published: String,
    images: Images,
}

#[derive(Clone, Debug, Deserialize)]
struct Images {
    hub: Image,
}

#[derive(Clone, Debug, Deserialize)]
struct Image {
    digest: String,
    #[serde(default)]
    platforms: std::collections::BTreeMap<String, String>,
}

impl Releases {
    pub fn read(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }

    fn has(&self, release: &str, image: &str, now: Millis) -> bool {
        let since = iso(now - RELEASE_COUNTS_FOR);
        self.releases
            .iter()
            .any(|r| r.release == release && r.published.as_str() >= since.as_str() && (r.images.hub.digest == image || r.images.hub.platforms.values().any(|d| d == image)))
    }
}

fn iso(at: Millis) -> String {
    tilee_log::iso(std::time::UNIX_EPOCH + std::time::Duration::from_millis(at.max(0).cast_unsigned()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Standing {
    /// It says that it runs an official release.
    Official,
    /// It says nothing that could be looked up. Marked so wherever its name stands.
    Unproven,
    /// It says that it was changed. It may not take part.
    Changed,
}

/// The rule.
pub fn standing(build: Option<&Build>, releases: &Releases, now: Millis) -> Standing {
    match build {
        Some(Build::Changed(_)) => Standing::Changed,
        Some(Build::Release { release, image }) if releases.has(release, image, now) => Standing::Official,
        _ => Standing::Unproven,
    }
}

/// How much one server may say here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Most {
    pub messages_a_minute: u32,
    pub offers_an_hour: u32,
    /// Offers of this server that wait for one person's answer.
    pub offers_waiting: u32,
}

impl Standing {
    pub fn most(self) -> Most {
        match self {
            Self::Official => Most { messages_a_minute: 600, offers_an_hour: 100, offers_waiting: 5 },
            Self::Unproven => Most { messages_a_minute: 120, offers_an_hour: 20, offers_waiting: 3 },
            Self::Changed => Most { messages_a_minute: 0, offers_an_hour: 0, offers_waiting: 0 },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = r#"{ "version": 1, "source": "https://github.com/andretheile/tilee", "releases": [
        { "release": "v0.6.0", "published": "2026-12-24T10:12:00Z", "commit": "0", "images": {
            "hub": { "name": "ghcr.io/x/hub", "digest": "sha256:aa", "platforms": { "linux/amd64": "sha256:ab", "linux/arm64": "sha256:ac" } },
            "workspace": { "name": "ghcr.io/x/workspace", "digest": "sha256:ff", "platforms": {} } } },
        { "release": "v0.5.0", "published": "2026-01-10T00:00:00Z", "commit": "0", "images": { "hub": { "name": "ghcr.io/x/hub", "digest": "sha256:55" } } } ] }"#;
    /// 2026-12-25T00:00:00Z
    const NOW: Millis = 1_798_156_800_000;
    const DAY: Millis = 24 * 60 * 60 * 1000;

    fn said(build: &str, now: Millis) -> Standing {
        #[derive(Deserialize)]
        struct Card {
            #[serde(default, deserialize_with = "build_or_none")]
            build: Option<Build>,
        }
        let card: Card = serde_json::from_str(&format!("{{{build}}}")).unwrap();
        standing(card.build.as_ref(), &Releases::read(LIST).unwrap(), now)
    }

    #[test]
    fn an_official_build_is_one_in_the_list() {
        for image in ["sha256:aa", "sha256:ab", "sha256:ac"] {
            assert_eq!(said(&format!(r#""build": {{ "release": "v0.6.0", "image": "{image}" }}"#), NOW), Standing::Official);
        }
        for build in [
            r#""build": { "release": "v0.6.0", "image": "sha256:ff" }"#,
            r#""build": { "release": "v0.6.1", "image": "sha256:aa" }"#,
            r#""build": { "release": "v0.5.0", "image": "sha256:aa" }"#,
            r#""build": { "release": "v0.6.0" }"#,
            r#""build": null"#,
            r#""build": 7"#,
            r#""build": "official""#,
            "",
        ] {
            assert_eq!(said(build, NOW), Standing::Unproven, "{build}");
        }
        assert_eq!(said(r#""build": "changed""#, NOW), Standing::Changed);
        assert_eq!(standing(Some(&Build::Release { release: "v0.6.0".into(), image: "sha256:aa".into() }), &Releases::default(), NOW), Standing::Unproven);
    }

    #[test]
    fn a_release_counts_for_a_year() {
        let old = r#""build": { "release": "v0.5.0", "image": "sha256:55" }"#;
        assert_eq!(said(old, NOW), Standing::Official);
        assert_eq!(said(old, NOW + 30 * DAY), Standing::Unproven);
    }

    #[test]
    fn a_build_is_written_as_it_is_read() {
        for text in [r#"{"release":"v0.6.0","image":"sha256:aa"}"#, r#""changed""#] {
            assert_eq!(serde_json::to_string(&serde_json::from_str::<Build>(text).unwrap()).unwrap(), text);
        }
    }
}
