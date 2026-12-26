//! How much of the internet an agent's own tools for the web have in a run of the assistant or of a routine. Its commands
//! have none in such a run, whatever the level; a run of the builder always has all of it.

use crate::addresses::is_host_label;
use crate::checked::{checked_text, words};
use crate::json;
use crate::said::{HUB, Part, Sentence};
use crate::text::{first_units, units};

words! {
    /// The levels, from the strictest: a run at one could do less with what it can read than at any after it.
    #[schemars(rename = "InternetLevel")]
    Level, "a level of internet" {
        /// None.
        Off = "off",
        Search = "search",
        /// Searching, and pages on the sites that the person listed.
        Sites = "sites",
        /// Searching, and any page.
        Open = "open",
    }
}

checked_text! {
    /// A site that a person listed: a host's name in lower case, or `*.` and one for it and its subdomains. It is taken
    /// as it is or not at all, so that what is stored is what was asked for.
    Site, check_site, NoSite
}

/// Why a text is no site, for whoever sent it.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct NoSite(String);

impl Level {
    /// The level that an agent gives a run for this one, if `can` are those it can give: this one, or the most open of
    /// the stricter ones. None when it can be as strict as this with none, and then the run must not start: no run
    /// ever has more than it was meant to.
    pub fn given(self, can: &[Self]) -> Option<Self> {
        can.iter().copied().filter(|level| *level <= self).max()
    }

    /// What a run that was steered by somebody else could do at this level.
    pub fn means(self) -> Sentence {
        HUB.code(&format!("internet.level.{self}")).expect("there is one for each level").say([])
    }

    /// What an agent does that cannot give this level: which one its runs get instead, or that none will start and which
    /// levels are left to choose. None when it can give it.
    pub fn cannot(self, agent: &str, can: &[Self]) -> Option<Sentence> {
        let agent = ("agent", Part::from(agent));
        match self.given(can) {
            Some(given) if given == self => None,
            Some(given) => Some(HUB.code(&format!("internet.stricter.{self}.{given}"))?.say([agent])),
            None => {
                let mut left = can.to_vec();
                left.sort_unstable();
                left.dedup();
                let named = ["a", "b", "c"].into_iter().zip(&left).map(|(name, level)| (name, Part::from(level.as_str())));
                Some(HUB.code(&format!("internet.refuses.{self}.{}", left.len()))?.say([agent].into_iter().chain(named)))
            }
        }
    }
}

impl Site {
    /// The most sites that a person can list.
    pub const MAX: usize = 50;

    /// Whether a page of this host is on the site. The host is as a URL has it, or as somebody wrote it.
    pub fn has(&self, host: &str) -> bool {
        let host = host.to_ascii_lowercase();
        let host = host.strip_suffix('.').unwrap_or(&host);
        match self.strip_prefix("*.") {
            Some(site) => host.strip_suffix(site).is_some_and(|before| before.is_empty() || before.ends_with('.')),
            None => *host == **self,
        }
    }
}

fn check_site(site: &str) -> Result<(), NoSite> {
    let not = |why: &str| Err(NoSite(format!("{} {why}", json::stringify(&first_units(site, 80).into()))));
    if !(1..=253).contains(&units(site)) {
        return not("is not a host name: 1 to 253 characters");
    }
    if site.contains('/') {
        return not(r#"is an address; give only its host name, such as "example.org""#);
    }
    if site.contains([':', '[', ']', '@']) {
        return not("has a port, a user or an address in brackets; give only the host name");
    }
    if site.to_lowercase() != site {
        return not("must be in lower case");
    }
    if site.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return not("is an IP address; give the site's host name");
    }
    let name = site.strip_prefix("*.").unwrap_or(site);
    let has_top = name.rsplit_once('.').is_some_and(|(_, top)| top.contains(|c: char| c.is_ascii_lowercase()));
    if !has_top || !name.split('.').all(is_host_label) {
        return not(r#"is not a host name: letters, digits and hyphens in parts of at most 63, at least two parts, and "*." only at the start"#);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::Level::{Off, Open, Search, Sites};
    use super::*;

    #[test]
    fn an_agent_never_gives_more_than_was_asked_for() {
        for (asked, can, given) in [
            (Sites, &[Off, Search][..], Some(Search)),
            (Open, &[Off, Search, Sites], Some(Sites)),
            (Search, &[Open, Off], Some(Off)),
            (Sites, &Level::ALL, Some(Sites)),
            // One whose search has no switch.
            (Off, &[Search, Open], None),
            (Search, &[Open], None),
            (Open, &[], None),
        ] {
            assert_eq!(asked.given(can), given, "{asked} of {can:?}");
        }
    }

    #[test]
    fn a_person_hears_what_an_agent_does_instead() {
        let cannot = |agent: &str, level: Level, can: &[Level]| level.cannot(agent, can).map(|sentence| sentence.text);
        assert_eq!(cannot("ChatGPT", Search, &[Off, Open]).as_deref(), Some("ChatGPT cannot be kept to searching; it will have no web tools."));
        assert_eq!(cannot("ChatGPT", Sites, &[Off, Open]).as_deref(), Some("ChatGPT cannot limit pages to your sites; it will have no web tools."));
        assert_eq!(
            cannot("Google AI", Off, &[Open, Search]).as_deref(),
            Some("Google AI cannot switch its web search off, so its runs will not start at “off”: choose another AI, or one of the levels “search” or “open”.")
        );
        assert_eq!(
            cannot("Example CLI", Search, &[Open]).as_deref(),
            Some("Example CLI cannot be kept to searching, so its runs will not start at “search”: choose another AI, or the level “open”.")
        );
        assert_eq!(cannot("Claude", Search, &Level::ALL), None);
    }

    /// Every way in which an agent can fall short has its sentence.
    #[test]
    fn no_sentence_is_missing() {
        for level in Level::ALL {
            assert!(!level.means().text.is_empty());
            for which in 0..16 {
                let can: Vec<Level> = Level::ALL.into_iter().enumerate().filter(|(i, _)| which & (1 << i) != 0).map(|(_, level)| level).collect();
                assert_eq!(level.cannot("ChatGPT", &can).is_none(), can.contains(&level), "{level} of {can:?}");
            }
        }
    }

    #[test]
    fn a_site_is_a_hosts_name_and_nothing_more() {
        for good in ["example.org", "*.example.org", "xn--mnchen-3ya.example", "1.example.x1"] {
            assert_eq!(Site::try_from(good).as_deref(), Ok(good));
        }
        let too_long = format!("{}.org", "a.".repeat(125));
        for (bad, why) in [
            ("", "is not a host name: 1 to 253"),
            (&too_long, "is not a host name: 1 to 253"),
            ("https://example.org", "is an address"),
            ("example.org/x", "is an address"),
            ("example.org:8443", "has a port"),
            ("anna@example.org", "has a port, a user"),
            ("Example.org", "must be in lower case"),
            ("192.168.1.5", "is an IP address"),
            ("example", "is not a host name: letters"),
            ("example.1", "is not a host name: letters"),
            ("a.*.org", "is not a host name: letters"),
            ("*.org", "is not a host name: letters"),
            ("example.org.", "is not a host name: letters"),
            ("münchen.example", "is not a host name: letters"),
            ("-a.example", "is not a host name: letters"),
        ] {
            let said = Site::try_from(bad).unwrap_err().to_string();
            assert!(said.contains(&format!(" {why}")), "{bad}: {said}");
        }
        assert_eq!(Site::try_from("a\"b").unwrap_err().to_string().split(" is").next(), Some(r#""a\"b""#));
    }

    #[test]
    fn a_site_with_a_star_has_its_subdomains() {
        let has = |site: &str, host: &str| Site::try_from(site).unwrap().has(host);
        assert!(has("example.org", "Example.org."));
        assert!(!has("example.org", "www.example.org"));
        assert!(has("*.example.org", "example.org") && has("*.example.org", "a.b.example.org"));
        assert!(!has("*.example.org", "anexample.org"));
    }
}
