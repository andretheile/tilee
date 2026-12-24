//! Where the vendors of the agents sign people in. A link for that comes from a program in a workspace, so it is looked at
//! before a person sees it: by the runner, and by the hub again, which does not trust what a workspace sends.

use url::Url;

use crate::agents::Agent;

/// The hosts that serve more than the vendor's sign-in have a rule for the rest of the link too.
enum Rest {
    /// The host is there for the sign-in, or is the vendor's alone.
    Any,
    /// Nothing after this path.
    Only(&'static str),
    /// One of these paths, and exactly one address to return to.
    Returns { paths: &'static [&'static str], to: fn(&str) -> bool },
}

impl Agent {
    /// The hosts on which this agent's vendor signs people in; none for one that has no guided sign-in.
    pub fn sign_in_hosts(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &["claude.com", "claude.ai", "platform.claude.com"],
            Self::Codex => &["auth.openai.com"],
            Self::Grok => &["cursor.com"],
            Self::Antigravity => &["accounts.google.com"],
            Self::Copilot => &["github.com"],
            Self::Opencode => &[],
        }
    }

    fn rest_of_sign_in(self) -> Rest {
        match self {
            // Cursor's whole site is there. The page that hands the login to the program is one of its own.
            Self::Grok => Rest::Returns { paths: &["/api/auth/login"], to: |back| back.starts_with("/loginDeepControl?") },
            // Google signs people in here for every application.
            Self::Antigravity => Rest::Returns { paths: &["/o/oauth2/auth", "/o/oauth2/v2/auth"], to: |back| back == "https://antigravity.google/oauth-callback" },
            // All of GitHub is there. The code is shown beside the link, so nothing has to travel in it.
            Self::Copilot => Rest::Only("/login/device"),
            Self::Claude | Self::Codex | Self::Opencode => Rest::Any,
        }
    }

    /// Whether a link leads to the page on which this agent's vendor signs people in, for this agent and nothing else.
    pub fn signs_in_at(self, link: &str) -> bool {
        let Ok(url) = Url::parse(link) else { return false };
        let is_plain = url.scheme() == "https" && url.username().is_empty() && url.password().is_none() && url.port().is_none();
        if !is_plain || !url.host_str().is_some_and(|host| self.sign_in_hosts().contains(&host)) {
            return false;
        }
        match self.rest_of_sign_in() {
            Rest::Any => true,
            Rest::Only(path) => url.path() == path && !link.contains(['?', '#']),
            Rest::Returns { paths, to } => {
                let mut backs = url.query_pairs().filter(|(name, _)| name == "redirect_uri").map(|(_, back)| back);
                paths.contains(&url.path()) && backs.next().is_some_and(|back| to(&back)) && backs.next().is_none()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_runner_shows_links_on_the_same_hosts() {
        for agent in Agent::ALL {
            let adapter = format!("{}/../../runner/src/agents/{agent}.ts", env!("CARGO_MANIFEST_DIR"));
            let adapter = std::fs::read_to_string(&adapter).unwrap();
            let hosts = adapter.split_once(" hosts: [").and_then(|(_, rest)| rest.split_once(']'));
            let hosts: Vec<_> = hosts.iter().flat_map(|(hosts, _)| hosts.split('\'').skip(1).step_by(2)).collect();
            assert_eq!(agent.sign_in_hosts(), hosts, "{agent}");
        }
    }

    #[test]
    fn a_link_is_on_exactly_the_vendors_host() {
        assert!(Agent::Claude.signs_in_at("https://claude.ai/oauth/authorize?code=true"));
        assert!(Agent::Codex.signs_in_at("https://AUTH.openai.com:443/codex/device"));
        for link in [
            "https://claude.example-login.net/oauth/authorize",
            "https://claude.ai.evil.example/oauth/authorize",
            "https://evil.example/claude.ai/oauth/authorize",
            "https://claude.ai@evil.example/",
            "https://someone@claude.ai/",
            "https://claude.ai:8443/",
            "http://claude.ai/",
            "https://claude.ai./",
            "https://auth.openai.com/codex/device",
            "claude.ai",
            "",
        ] {
            assert!(!Agent::Claude.signs_in_at(link), "{link}");
        }
        assert!(!Agent::Opencode.signs_in_at("https://opencode.ai/"));
    }

    #[test]
    fn googles_sign_in_is_only_for_antigravity_and_goes_back_to_it() {
        let good = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=s";
        assert!(Agent::Antigravity.signs_in_at(good) && Agent::Antigravity.signs_in_at(&good.replace("/v2/", "/")));
        assert!(!Agent::Claude.signs_in_at(good));
        for (from, to) in [
            ("/o/oauth2/v2/auth", "/ServiceLogin"),
            ("antigravity.google", "mail.example"),
            ("oauth-callback", "oauth-callback%2F..%2Fevil"),
            ("redirect_uri", "other"),
            ("&state", "&redirect_uri=https%3A%2F%2Fevil.example&state"),
        ] {
            assert!(!Agent::Antigravity.signs_in_at(&good.replace(from, to)), "{to}");
        }
    }

    #[test]
    fn cursors_sign_in_is_one_path_that_hands_the_login_to_the_program() {
        let at = |rest: &str| Agent::Grok.signs_in_at(&format!("https://cursor.com{rest}"));
        assert!(at("/api/auth/login?redirect_uri=%2FloginDeepControl%3Fmode%3Dlogin&force_login=true"));
        for rest in [
            "/loginDeepControl?state=x",
            "/settings",
            "/api/auth/login/other?redirect_uri=%2FloginDeepControl%3F",
            "/api/auth/login",
            "/api/auth/login?redirect_uri=https%3A%2F%2Fevil.example%2FloginDeepControl%3F",
            "/api/auth/login?redirect_uri=%2F%2Fevil.example%2FloginDeepControl%3F",
            "/api/auth/login?redirect_uri=%2FloginDeepControl%3F&redirect_uri=%2Fsettings",
        ] {
            assert!(!at(rest), "{rest}");
        }
    }

    #[test]
    fn githubs_sign_in_is_exactly_its_page_for_devices() {
        assert!(Agent::Copilot.signs_in_at("https://GitHub.com/login/device"));
        for link in [
            "https://github.com/login/device?",
            "https://github.com/login/device?user_code=ABCD-1234",
            "https://github.com/login/device#code",
            "https://github.com/login/device/select_account",
            "https://github.com/LOGIN/device",
            "https://github.com/login/oauth/authorize?client_id=x",
            "https://gist.github.com/login/device",
            "https://evilgithub.com/login/device",
        ] {
            assert!(!Agent::Copilot.signs_in_at(link), "{link}");
        }
    }
}
