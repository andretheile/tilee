//! An app, as it says who it is: by the document at its own https address, or by registering here.

use serde::Deserialize;
use serde_json::Value;
use tilee_kit::Time;
use url::Url;

/// The rights that a person can give an app, in the order in which they are named.
pub(crate) const RIGHTS: [&str; 3] = ["board:read", "board:write", "board:assistant"];
/// Asks for access that goes on while the person is away, which every app here has.
pub(crate) const OFFLINE: &str = "offline_access";

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct App {
    /// `mc_…`, or the address of its document.
    pub id: String,
    pub name: String,
    /// Where it may send a person back, as it wrote it.
    pub returns: Vec<String>,
    pub proof: Proof,
    /// When its document was read last; `None` for one that registered.
    pub read_at: Option<Time>,
}

/// How an app shows that it is itself when it gets its tokens.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Proof {
    /// Not at all: anybody could take out of it what it would know.
    None,
    #[default]
    ClientSecretBasic,
    ClientSecretPost,
}

impl Proof {
    pub const ALL: [Self; 3] = [Self::None, Self::ClientSecretBasic, Self::ClientSecretPost];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::ClientSecretBasic => "client_secret_basic",
            Self::ClientSecretPost => "client_secret_post",
        }
    }

    pub fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|proof| proof.as_str() == name)
    }
}

/// An address that an app can name for sending a person back: by https, or to a program on the person's own computer.
#[derive(Clone, Debug)]
pub(crate) struct ReturnAddress(Url);

impl ReturnAddress {
    const LONGEST: usize = 2000;

    pub fn read(text: &str) -> Option<Self> {
        if text.is_empty() || text.len() > Self::LONGEST || text.contains('#') {
            return None;
        }
        let this = Self(Url::parse(text).ok()?);
        let names_somebody = !this.0.username().is_empty() || this.0.password().is_some();
        (!names_somebody && (this.0.scheme() == "https" || this.0.scheme() == "http" && this.is_here())).then_some(this)
    }

    pub fn url(&self) -> &Url {
        &self.0
    }

    /// With the port, if it is not the usual one.
    pub fn host(&self) -> &str {
        self.0.authority()
    }

    /// Whether it is on the computer that the person sits at.
    pub fn is_here(&self) -> bool {
        matches!(self.0.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
    }

    /// Whether they differ only in the port, which a program on the person's computer takes as it finds one free.
    fn is_but_for_port(&self, other: &Self) -> bool {
        let but_port = |Self(url): &Self| (url.scheme().to_owned(), url.host_str().map(str::to_owned), url.path().to_owned(), url.query().map(str::to_owned));
        self.is_here() && but_port(self) == but_port(other)
    }
}

impl App {
    /// Whether it named this address, character for character; on the person's computer with any port.
    pub fn named(&self, text: &str, address: &ReturnAddress) -> bool {
        self.returns.iter().any(|named| named == text || address.is_here() && ReturnAddress::read(named).is_some_and(|named| named.is_but_for_port(address)))
    }
}

/// The name of an app as one line that a person can read, or `otherwise` when nothing is left of it.
pub(crate) fn name_of(said: Option<&Value>, otherwise: &str) -> String {
    const LONGEST: usize = 80;
    // They show nothing, or turn the text around.
    let is_hidden = |letter: &char| matches!(letter, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}');
    let seen: String = said.and_then(Value::as_str).unwrap_or_default().chars().filter(|letter| !is_hidden(letter)).collect();
    let line = seen.split(|letter: char| letter.is_control() || letter.is_whitespace()).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    let name: String = line.chars().take(LONGEST).collect();
    let name = name.trim();
    if name.is_empty() { otherwise } else { name }.to_owned()
}

/// Why this cannot be the address of an app's document, if it cannot.
pub(crate) fn problem_of_address(text: &str) -> Option<&'static str> {
    if text.chars().count() > 300 {
        return Some("its address is longer than 300 characters");
    }
    let Ok(url) = Url::parse(text) else { return Some("it is no address") };
    let is_dots = |step: &str| matches!(step.to_ascii_lowercase().replace("%2e", ".").as_str(), "." | "..");
    Some(match () {
        () if url.scheme() != "https" => "its address is not https",
        () if !url.username().is_empty() || url.password().is_some() => "its address carries a name or a password",
        () if text.contains(['?', '#']) => "its address has a query or a fragment",
        () if text.split('/').skip(3).any(is_dots) => "its address has a dot segment",
        () if url.path() == "/" => "its address has no path",
        () if url.as_str() != text => "its address is not written as an address is (lower-case host, no default port)",
        () => return None,
    })
}

/// What an app says of itself when it registers, as far as it is taken.
#[derive(Debug, PartialEq)]
pub(crate) struct Registration {
    pub name: String,
    pub returns: Vec<String>,
    pub proof: Proof,
    pub grant_types: Vec<&'static str>,
}

/// Why an app cannot register, in the words of the protocol: the code, and what is wrong.
#[derive(Debug, PartialEq)]
pub(crate) struct NotRegistered(pub &'static str, pub String);

impl Registration {
    /// What was sent, with where a person may be sent back said by `may_return_to`.
    pub fn read(sent: &Value, may_return_to: impl Fn(&ReturnAddress) -> Result<(), String>) -> Result<Self, NotRegistered> {
        #[derive(Deserialize)]
        struct Sent {
            client_name: Option<Value>,
            #[serde(default)]
            token_endpoint_auth_method: Proof,
            grant_types: Option<Vec<String>>,
            response_types: Option<Vec<String>>,
        }
        let bad_address = |what: &str| NotRegistered("invalid_redirect_uri", what.to_owned());
        let bad = |what: &str| NotRegistered("invalid_client_metadata", what.to_owned());

        let fields = sent.as_object().ok_or_else(|| bad("the body is a JSON object of client metadata"))?;
        let addresses = fields.get("redirect_uris").and_then(Value::as_array).filter(|addresses| (1..=5).contains(&addresses.len()));
        let addresses = addresses.ok_or_else(|| bad_address("redirect_uris lists 1 to 5 return addresses"))?;
        let sent = Sent::deserialize(sent).map_err(|error| bad(&error.to_string()))?;
        let (mut returns, mut host) = (Vec::<String>::new(), String::new());
        for address in addresses {
            let read = address.as_str().and_then(|text| Some((text, ReturnAddress::read(text)?)));
            let (text, address) = read.ok_or_else(|| bad_address("each return address is https (or http on this machine), without a name, a password or a fragment"))?;
            may_return_to(&address).map_err(|why| bad_address(&why))?;
            if returns.is_empty() {
                address.host().clone_into(&mut host);
            }
            if !returns.iter().any(|known| known == text) {
                returns.push(text.to_owned());
            }
        }
        if sent.response_types.is_some_and(|types| !types.iter().any(|kind| kind == "code")) {
            return Err(bad("response_types holds \"code\": this server knows the authorization code flow only"));
        }
        let knows = |kind: &&str| sent.grant_types.as_ref().is_none_or(|types| types.iter().any(|named| named == kind));
        let grant_types: Vec<_> = ["authorization_code", "refresh_token"].into_iter().filter(knows).collect();
        if grant_types.is_empty() {
            return Err(bad("grant_types holds authorization_code: this server knows the authorization code flow only"));
        }
        Ok(Self { name: name_of(sent.client_name.as_ref(), &host), returns, proof: sent.token_endpoint_auth_method, grant_types })
    }
}

/// What an app's document says of it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Document {
    pub name: String,
    pub returns: Vec<String>,
}

/// Reads the document of the app whose address is `id`, or says why it is none. The app never has a secret here, as its
/// document is public.
pub(crate) fn read_document(id: &str, bytes: &[u8]) -> Result<Document, &'static str> {
    #[derive(Deserialize)]
    struct Sent {
        client_id: String,
        client_name: Option<Value>,
        redirect_uris: Vec<Value>,
        token_endpoint_auth_method: Option<OneOrMore>,
        token_endpoint_auth_methods_supported: Option<Vec<String>>,
    }
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMore {
        One(String),
        More(Vec<String>),
    }

    let document: Value = serde_json::from_slice(bytes).map_err(|_| "the app's metadata document is not JSON")?;
    let document = Sent::deserialize(document).ok().filter(|document| (1..=10).contains(&document.redirect_uris.len()));
    let document = document.ok_or("the app's metadata document needs client_id and 1 to 10 redirect_uris")?;
    if document.client_id != id {
        return Err("the app's metadata document names another client_id than its own address");
    }
    let has_none = |methods: &[String]| methods.iter().any(|method| method == "none");
    // An app that can do more than one names all of them, and beside it the one that it likes best.
    if let Some(methods) = &document.token_endpoint_auth_methods_supported {
        if !has_none(methods) {
            return Err("an app with a metadata document has no secret here: its token_endpoint_auth_methods_supported must hold \"none\"");
        }
    } else if !document.token_endpoint_auth_method.is_none_or(|method| match method {
        OneOrMore::One(method) => method == "none",
        OneOrMore::More(methods) => has_none(&methods),
    }) {
        return Err("an app with a metadata document has no secret here: its token_endpoint_auth_method must be \"none\"");
    }
    let mut returns = Vec::new();
    for address in &document.redirect_uris {
        let address = address.as_str().filter(|text| ReturnAddress::read(text).is_some());
        let address = address.ok_or("a return address of the app's metadata document is not https (or http on this machine), or has a fragment")?;
        if !returns.iter().any(|known| known == address) {
            returns.push(address.to_owned());
        }
    }
    let host = Url::parse(id).map(|url| url.authority().to_owned()).unwrap_or_default();
    Ok(Document { name: name_of(document.client_name.as_ref(), &host), returns })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const BACK: &str = "https://claude.ai/api/mcp/auth_callback";

    fn app(returns: &[&str]) -> App {
        App { id: "mc_x".into(), name: "App".into(), returns: returns.iter().map(|&text| text.to_owned()).collect(), proof: Proof::None, read_at: None }
    }

    #[test]
    fn a_person_goes_back_to_an_address_that_the_app_named() {
        let named = |returns: &[&str], asked: &str| ReturnAddress::read(asked).is_some_and(|address| app(returns).named(asked, &address));
        assert!(named(&[BACK], BACK));
        for other in ["https://claude.ai/api/mcp/auth_callback/", "https://CLAUDE.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback?x=1"] {
            assert!(!named(&[BACK], other), "{other}");
        }
        let here = ["http://127.0.0.1/callback"];
        assert!(named(&here, "http://127.0.0.1:53111/callback"));
        for other in ["http://127.0.0.1:53111/other", "https://127.0.0.1:53111/callback", "http://localhost:53111/callback", "http://127.0.0.1:53111/callback?x=1"] {
            assert!(!named(&here, other), "{other}");
        }
        for none in ["", "claude.ai/x", "http://claude.ai/x", "https://a@claude.ai/x", "https://claude.ai/x#", "javascript:alert(1)", "tilee://back"] {
            assert!(ReturnAddress::read(none).is_none(), "{none}");
        }
    }

    #[test]
    fn a_document_has_an_address_as_one_is_written() {
        for good in ["https://claude.ai/oauth/claude-client-metadata", "https://app.example:8443/a/b.json", "https://app.example/a..b/c"] {
            assert_eq!(problem_of_address(good), None, "{good}");
        }
        let long = format!("https://app.example/{}", "x".repeat(300));
        for bad in [
            "http://app.example/client.json",
            "https://app.example",
            "https://app.example/",
            "https://user@app.example/client.json",
            "https://app.example/client.json?x=1",
            "https://app.example/client.json#x",
            "https://app.example/a/../client.json",
            "https://app.example/a/%2e%2E/client.json",
            "https://app.example/./client.json",
            "https://APP.example/client.json",
            "https://app.example:443/client.json",
            &long,
            "not an address",
        ] {
            assert!(problem_of_address(bad).is_some(), "{bad}");
        }
    }

    #[test]
    fn a_document_is_the_one_of_its_address_and_has_no_secret() {
        let id = "https://app.example/client.json";
        let read = |document: Value| read_document(id, document.to_string().as_bytes());
        assert_eq!(
            read(json!({ "client_id": id, "client_name": "Claude\n(the app)", "redirect_uris": [BACK, BACK], "logo_uri": "https://app.example/logo.png" })),
            Ok(Document { name: "Claude (the app)".into(), returns: vec![BACK.into()] })
        );
        assert_eq!(read(json!({ "client_id": id, "redirect_uris": [BACK], "token_endpoint_auth_method": ["none"] })).unwrap().name, "app.example");
        // As ChatGPT's: it can do without a secret, and would rather have a key.
        let both = json!({ "client_id": id, "redirect_uris": [BACK], "token_endpoint_auth_methods_supported": ["none", "private_key_jwt"], "token_endpoint_auth_method": "private_key_jwt" });
        assert!(read(both).is_ok());
        for wrong in [
            json!([]),
            json!({ "client_id": id }),
            json!({ "client_id": id, "redirect_uris": [] }),
            json!({ "client_id": id, "redirect_uris": vec![BACK; 11] }),
            json!({ "client_id": "https://app.example/other.json", "redirect_uris": [BACK] }),
            json!({ "client_id": id, "redirect_uris": [BACK], "token_endpoint_auth_method": "client_secret_basic" }),
            json!({ "client_id": id, "redirect_uris": [BACK], "token_endpoint_auth_method": ["private_key_jwt"] }),
            json!({ "client_id": id, "redirect_uris": [BACK], "token_endpoint_auth_methods_supported": ["private_key_jwt"], "token_endpoint_auth_method": "none" }),
            json!({ "client_id": id, "redirect_uris": [BACK], "token_endpoint_auth_methods_supported": "none" }),
            json!({ "client_id": id, "redirect_uris": ["http://claude.ai/cb"] }),
            json!({ "client_id": id, "redirect_uris": [format!("{BACK}#x")] }),
            json!({ "client_id": id, "redirect_uris": [42] }),
        ] {
            assert!(read(wrong.clone()).is_err(), "{wrong}");
        }
        assert!(read_document(id, b"nope").is_err());
    }

    #[test]
    fn a_registration_is_taken_as_far_as_it_is_known_here() {
        let register = |sent: Value| {
            Registration::read(&sent, |address| if address.host() == "evil.example" { Err("this server does not send people back to evil.example".into()) } else { Ok(()) })
        };
        let taken = register(
            json!({ "redirect_uris": [BACK, BACK, "https://claude.ai/2"], "client_name": 4, "grant_types": ["authorization_code", "password"], "response_types": ["code", "token"], "x": 1 }),
        );
        let expected = Registration {
            name: "claude.ai".into(),
            returns: vec![BACK.into(), "https://claude.ai/2".into()],
            proof: Proof::ClientSecretBasic,
            grant_types: vec!["authorization_code"],
        };
        assert_eq!(taken, Ok(expected));
        assert_eq!(register(json!({ "redirect_uris": [BACK], "token_endpoint_auth_method": "none" })).unwrap().proof, Proof::None);
        let refused = |sent: Value| register(sent).unwrap_err().0;
        for wrong in [
            json!({}),
            json!({ "redirect_uris": [] }),
            json!({ "redirect_uris": vec![BACK; 6] }),
            json!({ "redirect_uris": ["http://claude.ai/x"] }),
            json!({ "redirect_uris": [4] }),
        ] {
            assert_eq!(refused(wrong), "invalid_redirect_uri");
        }
        assert_eq!(
            register(json!({ "redirect_uris": ["https://evil.example/x"] })),
            Err(NotRegistered("invalid_redirect_uri", "this server does not send people back to evil.example".into()))
        );
        for wrong in [
            json!([]),
            json!({ "redirect_uris": [BACK], "token_endpoint_auth_method": "private_key_jwt" }),
            json!({ "redirect_uris": [BACK], "grant_types": ["password"] }),
            json!({ "redirect_uris": [BACK], "grant_types": "authorization_code" }),
            json!({ "redirect_uris": [BACK], "response_types": ["token"] }),
        ] {
            assert_eq!(refused(wrong), "invalid_client_metadata");
        }
    }

    #[test]
    fn a_name_is_one_short_line() {
        let name = |said: &str| name_of(Some(&said.into()), "app.example");
        assert_eq!(name(&format!("A\nB\u{202e}{}", "c".repeat(200))), format!("A B{}", "c".repeat(77)));
        assert_eq!([name(" \u{200b}\u{a0} "), name_of(None, "app.example"), name_of(Some(&json!(4)), "app.example")], ["app.example"; 3]);
    }
}
