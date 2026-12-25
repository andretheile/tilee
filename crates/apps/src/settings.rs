//! What the operator says of apps: whether people may let one in, and where such an app may send them back.

use tilee_kit::settings::{self, Env, Wrong};
use tilee_rules::addresses::Server;
use url::Url;

use crate::app::ReturnAddress;

/// Where the tools are.
pub(crate) const TOOLS: &str = "/api/mcp";

#[derive(Debug)]
pub(crate) struct Settings {
    /// Who lets apps in, as the protocol names it: this server.
    pub issuer: String,
    /// What they are let into: the address of the tools.
    pub resource: String,
    /// The same server in the address of a tile.
    pub server: Server,
    pub returns: Returns,
}

/// Where Claude and ChatGPT send a person back. Google's relay for Gemini is not among them: it passes a code on to whichever
/// project its path names, so an operator adds it with the path of their own.
const USUAL: [&str; 3] = ["claude.ai", "claude.com", "chatgpt.com"];

/// Where an app may send a person back.
#[derive(Debug, Default)]
pub(crate) struct Returns {
    places: Vec<Place>,
    /// Any host, by https.
    anywhere: bool,
    /// A program on the person's own computer.
    here: bool,
}

/// A host, and the path below which an address has to be there.
#[derive(Debug, PartialEq)]
struct Place {
    host: String,
    path: Option<String>,
}

impl Settings {
    /// `None` when no app is let in.
    pub fn read(env: &Env, of_hub: &settings::Settings) -> Result<Option<Self>, Wrong> {
        if !env.switch("MCP", false)? || of_hub.is_local() {
            return Ok(None);
        }
        let origin = &of_hub.origin;
        if !origin.is_secure() {
            return Err(Wrong(format!(
                "MCP=on needs PUBLIC_ORIGIN on https (or http://localhost on one's own computer, for trying it): an app's vendor reaches the board from its own servers and keeps its \
                 tokens there; got {origin}"
            )));
        }
        let returns = Returns::read(env.get("MCP_REDIRECT_HOSTS"))?;
        let server = Server::at(origin.as_str()).map_err(|_| Wrong(format!("PUBLIC_ORIGIN has no name that a server can have: {origin}")))?;
        Ok(Some(Self { issuer: origin.to_string(), resource: format!("{origin}{TOOLS}"), server, returns }))
    }

    /// Whether this names the tools: the host in any case, and with a `/` at the end or without.
    pub(crate) fn is_resource(&self, named: &str) -> bool {
        let Ok(url) = Url::parse(named) else { return false };
        let says_more = url.query().is_some_and(|query| !query.is_empty()) || named.contains('#') || !url.username().is_empty() || url.password().is_some();
        let path = url.path();
        !says_more && format!("{}{}", url.origin().ascii_serialization(), path.strip_suffix('/').unwrap_or(path)) == self.resource
    }
}

impl Returns {
    fn read(named: Option<&str>) -> Result<Self, Wrong> {
        let mut returns = Self::default();
        let words: Vec<&str> = named.map_or_else(|| USUAL.to_vec(), |named| named.split(',').map(str::trim).filter(|word| !word.is_empty()).collect());
        if words.is_empty() {
            return Err(Wrong("MCP_REDIRECT_HOSTS names host names separated by commas, such as claude.ai,claude.com; or leave it unset".into()));
        }
        for word in words {
            match word.to_ascii_lowercase().as_str() {
                "*" => returns.anywhere = true,
                "loopback" => returns.here = true,
                _ => returns.places.push(Place::read(word).ok_or_else(|| {
                    Wrong(format!(
                        "MCP_REDIRECT_HOSTS names host names, or host names with a path (such as claude.ai or oauth-redirect.googleusercontent.com/r/my-project), separated by commas, \
                         \"loopback\" or \"*\"; \"{word}\" is none of them"
                    ))
                })?),
            }
        }
        Ok(returns)
    }

    pub fn allows(&self, address: &ReturnAddress) -> bool {
        let url = address.url();
        if address.is_here() {
            return self.here;
        }
        url.port().is_none() && (self.anywhere || self.places.iter().any(|place| place.has(url)))
    }

    /// Whether the operator allows only some paths at this host, so that one who reads of an address that was refused has to
    /// know its path as well.
    pub(crate) fn goes_by_path(&self, host: &str) -> bool {
        let mut of_host = self.places.iter().filter(|place| place.host == host).peekable();
        of_host.peek().is_some() && of_host.all(|place| place.path.is_some())
    }
}

impl Place {
    fn read(word: &str) -> Option<Self> {
        let (host, path) = word.split_at(word.find('/').unwrap_or(word.len()));
        let host = host.to_ascii_lowercase();
        let is_label = |label: &str| {
            (1..=63).contains(&label.len()) && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-') && !label.starts_with('-') && !label.ends_with('-')
        };
        if host.len() > 253 || !host.contains('.') || !host.split('.').all(is_label) {
            return None;
        }
        let path = path.trim_end_matches('/');
        let is_step = |step: &str| !matches!(step, "" | "." | "..") && step.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._~!$&'()*+,;=:@-".contains(&byte));
        if !path.is_empty() && !path[1..].split('/').all(is_step) {
            return None;
        }
        Some(Self { host, path: (!path.is_empty()).then(|| path.to_owned()) })
    }

    fn has(&self, url: &Url) -> bool {
        if url.host_str() != Some(self.host.as_str()) {
            return false;
        }
        let Some(path) = &self.path else { return true };
        // A relay behind the path may read an encoded separator as one, and so step out of it.
        let steps_out = |rest: &str| {
            let rest = rest.to_ascii_lowercase();
            ["%2f", "%5c", "%2e"].iter().any(|step| rest.contains(step))
        };
        url.path().strip_prefix(path.as_str()).is_some_and(|rest| (rest.is_empty() || rest.starts_with('/')) && !steps_out(rest))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allows(hosts: Option<&str>, address: &str) -> bool {
        Returns::read(hosts).unwrap().allows(&ReturnAddress::read(address).unwrap())
    }

    #[test]
    fn a_person_goes_back_only_to_hosts_that_the_operator_named() {
        for usual in ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/x", "https://chatgpt.com/connector/oauth/abc"] {
            assert!(allows(None, usual), "{usual}");
        }
        for other in ["https://sub.claude.ai/x", "https://claude.ai:8443/x", "https://claude.ai.evil.example/x", "https://evil.example/x", "http://localhost:3000/x"] {
            assert!(!allows(None, other), "{other}");
        }
        assert!(allows(Some("Claude.AI , loopback"), "https://claude.ai/x"));
        assert!(allows(Some("loopback"), "http://127.0.0.1:53111/x") && allows(Some("loopback"), "http://[::1]/x") && !allows(Some("loopback"), "https://claude.ai/x"));
        assert!(allows(Some("*"), "https://any.example/x") && !allows(Some("*"), "https://any.example:444/x") && !allows(Some("*"), "http://localhost/x"));
    }

    #[test]
    fn a_path_is_kept_to_in_whole_steps() {
        let relay = Some("oauth-redirect.googleusercontent.com/r/my-project/");
        let at = |path: &str| allows(relay, &format!("https://oauth-redirect.googleusercontent.com{path}"));
        assert!(at("/r/my-project") && at("/r/my-project/") && at("/r/my-project/a?x=1"));
        for out in ["/", "/r", "/r/my-project-2", "/r/other", "/r/my-project/../other", "/r/my-project/%2e%2e/other", "/r/my-project/..%2fother", "/r/my-project/%5Cother"] {
            assert!(!at(out), "{out}");
        }
        let returns = Returns::read(Some("a.example/x,b.example,b.example/y")).unwrap();
        assert!(returns.goes_by_path("a.example") && !returns.goes_by_path("b.example") && !returns.goes_by_path("c.example"));
    }

    #[test]
    fn a_word_that_is_no_host_stops_the_start() {
        for wrong in ["claude", "https://claude.ai", "claude.ai:443", "-a.example", "a..example", "a.example/x/../y", "a.example/x%2fy", "a.example/x//y", "a.example/a b", ", ,"] {
            assert!(Returns::read(Some(wrong)).is_err(), "{wrong}");
        }
    }
}
