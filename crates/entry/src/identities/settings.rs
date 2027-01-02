//! The identity providers that a server offers, in the file that `OIDC_FILE` names.
//!
//! Whatever is wrong with it stops the start with a sentence that says what to do. None of these ever has anything of the
//! file but the id of a provider, as the rest may be a secret that stands in the wrong place.

use std::fs::File;
use std::io::{self, Read as _};

use serde_json::{Map, Value};
use tilee_kit::settings::{Env, Origin, Wrong};
use tilee_net::Url;
use tilee_rules::text;

/// The most providers, and the largest file.
const MOST: usize = 8;
const LARGEST: u64 = 64 * 1024;
const FIELDS: [&str; 6] = ["id", "name", "issuer", "clientId", "clientSecret", "mailProven"];

/// One as the file has it.
#[derive(Clone, PartialEq, Eq)]
#[cfg_attr(test, derive(Debug))]
pub(super) struct Configured {
    /// In addresses and in what is stored: up to 20 lowercase letters, digits and hyphens.
    pub id: String,
    /// What the button says after "Continue with".
    pub name: String,
    /// Exactly as it is written, as a token must have it like that.
    pub issuer: String,
    pub client: String,
    pub secret: String,
    /// Whoever runs the server takes this provider's word for whose an e-mail address is.
    pub proves_addresses: bool,
}

/// Those that the server offers, in the file's order; none without a file.
///
/// It needs an address on https, or on this machine for a trial. Elsewhere on plain http another host could set the
/// cookies that somebody's sign-in depends on.
pub(super) fn read(env: &Env, origin: &Origin) -> Result<Vec<Configured>, Wrong> {
    const SEE: &str = "(docs/running-a-server.md, \"Sign-in with an identity provider\")";
    let Some(file) = env.get("OIDC_FILE") else { return Ok(Vec::new()) };
    if !origin.is_secure() {
        return Err(Wrong(format!(
            "OIDC_FILE needs PUBLIC_ORIGIN on https (or http://localhost on one's own computer): on plain http the cookies of a sign-in through a provider cannot be \
             kept from other hosts; set PUBLIC_ORIGIN to the https address people open, got {origin} {SEE}"
        )));
    }
    let bytes = read_file(file).map_err(|why| {
        Wrong(format!("OIDC_FILE {file} cannot be read by the hub's user ({why}): it holds the identity providers and must be readable by the user the hub runs as {SEE}"))
    })?;
    // What the parser says may have a part of the file.
    let json = serde_json::from_slice(&bytes).map_err(|_| format!("{file} is not JSON; it is {{ \"providers\": [ ... ] }}"));
    json.and_then(|json| providers(file, &json)).map_err(|wrong| Wrong(format!("OIDC_FILE: {wrong} {SEE}")))
}

fn read_file(file: &str) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(file)?.take(LARGEST + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LARGEST { Err(io::Error::other("more than 64 KB")) } else { Ok(bytes) }
}

fn providers(file: &str, json: &Value) -> Result<Vec<Configured>, String> {
    let whole = json.as_object().ok_or_else(|| format!("{file} must be an object {{ \"providers\": [ ... ] }}"))?;
    if whole.keys().any(|name| name != "providers") {
        return Err(format!("{file} has a field beside \"providers\"; take it out"));
    }
    let list = whole.get("providers").and_then(Value::as_array).filter(|list| !list.is_empty());
    let list = list.ok_or_else(|| format!("{file} names no provider in \"providers\"; leave OIDC_FILE unset to offer none"))?;
    if list.len() > MOST {
        return Err(format!("{file} names more than {MOST} providers"));
    }
    let mut providers: Vec<Configured> = Vec::new();
    for (at, one) in list.iter().enumerate() {
        let one = provider(at + 1, one)?;
        if providers.iter().any(|other| other.id == one.id) {
            return Err(format!("the id \"{}\" is named twice; each provider has an id of its own", one.id));
        }
        // Whoever somebody is belongs to an issuer. Two providers of one would be the same way in under two names.
        if providers.iter().any(|other| other.issuer == one.issuer) {
            return Err(format!("the provider \"{}\" has the issuer of another provider; each issuer is named once", one.id));
        }
        providers.push(one);
    }
    Ok(providers)
}

fn provider(at: usize, json: &Value) -> Result<Configured, String> {
    let fields = json.as_object().ok_or_else(|| format!("provider {at} must be an object with \"id\", \"name\", \"issuer\", \"clientId\" and \"clientSecret\""))?;
    if fields.keys().any(|name| !FIELDS.contains(&&**name)) {
        return Err(format!("provider {at} has a field the hub does not know; take it out (the fields are id, name, issuer, clientId, clientSecret and mailProven)"));
    }
    let id = word(fields, "id", 20).filter(|id| !id.starts_with('-') && id.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-')));
    let id = id.ok_or_else(|| format!("provider {at} needs an \"id\" of 1 to 20 lowercase letters, digits and hyphens, starting with a letter or digit"))?;
    let needs = |what: &str| format!("the provider \"{id}\" needs {what}");
    let name = word(fields, "name", 40).filter(|name| text::trim(name) == *name);
    let issuer = word(fields, "issuer", 2048).filter(|issuer| is_issuer(issuer));
    Ok(Configured {
        name: name.ok_or_else(|| needs("a \"name\" of 1 to 40 characters, what the sign-in button says after \"Continue with\""))?.to_owned(),
        issuer: issuer.ok_or_else(|| needs("an \"issuer\" that is an https address without a query or a fragment, exactly as the provider names itself"))?.to_owned(),
        client: word(fields, "clientId", 512).ok_or_else(|| needs("a \"clientId\", the client id the provider gave for this server"))?.to_owned(),
        secret: word(fields, "clientSecret", 4096).ok_or_else(|| needs("a \"clientSecret\", the client secret the provider gave for this server"))?.to_owned(),
        proves_addresses: match fields.get("mailProven") {
            None => false,
            Some(proves) => proves.as_bool().ok_or_else(|| format!("the provider \"{id}\" has a \"mailProven\" that is not true or false"))?,
        },
        id: id.to_owned(),
    })
}

/// A field that is a text of up to so many characters.
fn word<'a>(fields: &'a Map<String, Value>, name: &str, most: usize) -> Option<&'a str> {
    let breaks = |c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}');
    fields.get(name)?.as_str().filter(|word| (1..=most).contains(&word.chars().count()) && !word.contains(breaks))
}

fn is_issuer(text: &str) -> bool {
    !text.contains(|c: char| matches!(c, '?' | '#') || c.is_whitespace()) && Url::parse(text).is_ok_and(|url| is_reachable(&url, true))
}

/// Whether the server speaks to an address of a provider: on https, or on this machine where the provider itself is
/// there, as it is in a test. So nothing that a provider on https says ever sends a secret in plain.
pub(super) fn is_reachable(url: &Url, is_here: bool) -> bool {
    let is_plain = url.scheme() == "http" && is_here && matches!(url.host_str(), Some("127.0.0.1" | "localhost"));
    (url.scheme() == "https" || is_plain) && url.has_host() && url.username().is_empty() && url.password().is_none()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const SECRET: &str = "made-up-secret-value";

    fn one(change: Value) -> Value {
        let mut one = json!({ "id": "example", "name": "Example ID", "issuer": "https://id.example.org", "clientId": "board", "clientSecret": SECRET });
        one.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        one
    }

    fn read_at(origin: &str, content: &str) -> Result<Vec<Configured>, String> {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), content).unwrap();
        let env = [("OIDC_FILE", file.path().to_str().unwrap())].into_iter().collect();
        read(&env, &origin.parse().unwrap()).map_err(|Wrong(why)| why)
    }

    fn read_all(providers: &[Value]) -> Result<Vec<Configured>, String> {
        read_at("https://tilee.example", &json!({ "providers": providers }).to_string())
    }

    #[test]
    fn a_file_names_the_providers_in_their_order() {
        assert_eq!(read(&Env::default(), &"http://tilee.example".parse().unwrap()).map_err(|Wrong(why)| why), Ok(vec![]));
        let second = json!({ "id": "a-2", "name": "Zweite ID ✓", "issuer": "https://login.example.org/tenant/v2.0/", "mailProven": true });
        let first = Configured {
            id: "example".into(),
            name: "Example ID".into(),
            issuer: "https://id.example.org".into(),
            client: "board".into(),
            secret: SECRET.into(),
            proves_addresses: false,
        };
        let issuer = "https://login.example.org/tenant/v2.0/".into();
        let other = Configured { id: "a-2".into(), name: "Zweite ID ✓".into(), issuer, proves_addresses: true, ..first.clone() };
        assert_eq!(read_all(&[one(json!({})), one(second)]), Ok(vec![first, other]));
        for here in ["http://127.0.0.1:8080", "http://localhost", "http://localhost/realms/one"] {
            assert_eq!(read_all(&[one(json!({ "issuer": here }))]).unwrap()[0].issuer, here);
        }
    }

    #[test]
    fn it_needs_an_address_on_https_or_on_this_machine() {
        let content = json!({ "providers": [one(json!({}))] }).to_string();
        for origin in ["https://tilee.example", "http://localhost:4400", "http://127.0.0.1:4400"] {
            assert_eq!(read_at(origin, &content).unwrap().len(), 1, "{origin}");
        }
        for origin in ["http://tilee.example", "http://192.168.1.5:4400"] {
            let why = read_at(origin, &content).unwrap_err();
            assert!(why.starts_with("OIDC_FILE needs PUBLIC_ORIGIN on https ") && why.contains(&format!("got {origin} (docs/running-a-server.md")), "{why}");
        }
    }

    #[test]
    fn whatever_else_is_there_is_refused_with_what_to_do_and_without_what_it_was() {
        let whole = |content: Value| read_at("https://tilee.example", &content.to_string());
        let with = |change: Value| read_all(&[one(change)]);
        let many: Vec<_> = (0..9).map(|at| one(json!({ "id": format!("p{at}"), "issuer": format!("https://id{at}.example.org") }))).collect();
        for (read, why) in [
            (read_at("https://tilee.example", &format!("{{ not json {SECRET}")), "is not JSON"),
            (read_at("https://tilee.example", &" ".repeat(70_000)), "cannot be read by the hub's user (more than 64 KB)"),
            (whole(json!([])), "must be an object"),
            (whole(json!({ "providers": [], "more": 1 })), "a field beside \"providers\""),
            (whole(json!({ "providers": [] })), "names no provider"),
            (whole(json!({ "providers": SECRET })), "names no provider"),
            (read_all(&many), "more than 8 providers"),
            (read_all(&[json!(SECRET)]), "provider 1 must be an object"),
            (with(json!({ SECRET: SECRET })), "provider 1 has a field the hub does not know"),
            (with(json!({ "id": "Example" })), "needs an \"id\""),
            (with(json!({ "id": "-a" })), "needs an \"id\""),
            (with(json!({ "id": "a".repeat(21) })), "needs an \"id\""),
            (with(json!({ "name": "" })), "needs a \"name\""),
            (with(json!({ "name": " Example" })), "needs a \"name\""),
            (with(json!({ "name": "a\nb" })), "needs a \"name\""),
            (with(json!({ "name": "n".repeat(41) })), "needs a \"name\""),
            (with(json!({ "issuer": "http://id.example.org" })), "needs an \"issuer\""),
            (with(json!({ "issuer": "http://192.168.1.5" })), "needs an \"issuer\""),
            (with(json!({ "issuer": "https://id.example.org/?tenant=1" })), "needs an \"issuer\""),
            (with(json!({ "issuer": "https://id.example.org/#x" })), "needs an \"issuer\""),
            (with(json!({ "issuer": format!("https://a:{SECRET}@id.example.org") })), "needs an \"issuer\""),
            (with(json!({ "issuer": "https://id.example.org /" })), "needs an \"issuer\""),
            (with(json!({ "clientId": "" })), "needs a \"clientId\""),
            (with(json!({ "clientSecret": null })), "needs a \"clientSecret\""),
            (with(json!({ "mailProven": "yes" })), "\"mailProven\" that is not true or false"),
            (read_all(&[one(json!({})), one(json!({}))]), "the id \"example\" is named twice"),
            (read_all(&[one(json!({})), one(json!({ "id": "other" }))]), "\"other\" has the issuer of another provider"),
        ] {
            let refused = read.unwrap_err();
            assert!(refused.contains(why) && refused.starts_with("OIDC_FILE") && refused.contains("(docs/running-a-server.md, ") && !refused.contains(SECRET), "{refused}");
        }
        let missing = read(&[("OIDC_FILE", "/no/such/oidc.json")].into_iter().collect(), &"https://tilee.example".parse().unwrap());
        assert!(missing.unwrap_err().0.starts_with("OIDC_FILE /no/such/oidc.json cannot be read by the hub's user (No such file"));
    }
}
