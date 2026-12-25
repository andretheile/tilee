use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use aws_lc_rs::digest::{SHA256, digest};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::rsa::KeySize;
use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, Ed25519KeyPair, KeyPair as _, RSA_PKCS1_SHA256, RSA_PSS_SHA256, RsaKeyPair};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde_json::{Map, Value, json};
use url::Url;
use url::form_urlencoded::parse;

use crate::{Asked, Reply, Web};

/// What the server is to a provider.
const CLIENT: &str = "tilee-example-org";
const SECRET: &str = "made-up: client/secret";

/// An identity provider (OpenID Connect): it says what it is, has keys, and gives a token for a code, once, to whoever has
/// the client's secret and asked for the code. Whoever signs in there needs no page of it.
pub struct ProviderStandIn {
    /// What it calls itself, which is where it is.
    pub issuer: String,
    web: Web,
    has: Arc<Mutex<Has>>,
}

/// A key that it signs with.
pub struct SigningKey {
    id: String,
    algorithm: &'static str,
    pair: Pair,
}

enum Pair {
    Rsa(Box<RsaKeyPair>),
    P256(EcdsaKeyPair),
    Ed25519(Ed25519KeyPair),
}

struct Has {
    keys: Vec<SigningKey>,
    codes: HashMap<String, Code>,
    /// In seconds since 1970.
    now: Box<dyn Fn() -> i64 + Send>,
    /// What stands in its documents and its tokens instead of the usual, or besides.
    about: Value,
    jwks: Value,
    claims: Value,
    /// What it answers at a path instead of what belongs there.
    fails: HashMap<String, fn() -> Reply>,
}

struct Code {
    subject: String,
    nonce: String,
    back: String,
    challenge: String,
}

impl SigningKey {
    /// For `RS256`, `PS256`, `ES256` or `EdDSA`.
    pub fn new(algorithm: &'static str, id: &str) -> Self {
        let pair = match algorithm {
            "RS256" | "PS256" => Pair::Rsa(Box::new(RsaKeyPair::generate(KeySize::Rsa2048).unwrap())),
            "ES256" => Pair::P256(EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap()),
            "EdDSA" => Pair::Ed25519(Ed25519KeyPair::generate().unwrap()),
            other => panic!("nobody signs with {other} here"),
        };
        Self { id: id.to_owned(), algorithm, pair }
    }

    /// Its public half, as a provider shows it.
    pub fn public(&self) -> Value {
        let text = |number: &[u8]| URL_SAFE_NO_PAD.encode(number);
        let mut key = match &self.pair {
            Pair::Rsa(pair) => {
                // DER, whose numbers are as long as those of any key of 2048 bits.
                let der = pair.public_key().as_ref();
                json!({ "kty": "RSA", "n": text(&der[9..265]), "e": text(&der[267..]) })
            }
            Pair::P256(pair) => {
                let (x, y) = pair.public_key().as_ref()[1..].split_at(32);
                json!({ "kty": "EC", "crv": "P-256", "x": text(x), "y": text(y) })
            }
            Pair::Ed25519(pair) => json!({ "kty": "OKP", "crv": "Ed25519", "x": text(pair.public_key().as_ref()) }),
        };
        put(&mut key, &json!({ "kid": self.id, "use": "sig", "alg": self.algorithm }));
        key
    }

    /// A token signed with it. `header` stands in the usual one's place, or besides.
    pub fn sign(&self, header: &Value, claims: &Value) -> String {
        let mut whole = json!({ "alg": self.algorithm, "typ": "JWT", "kid": self.id });
        put(&mut whole, header);
        let signed = [&whole, claims].map(|part| URL_SAFE_NO_PAD.encode(part.to_string())).join(".");
        let signature = match &self.pair {
            Pair::Rsa(pair) => {
                let (mut signature, padding) = (vec![0; pair.public_modulus_len()], if self.algorithm == "PS256" { &RSA_PSS_SHA256 } else { &RSA_PKCS1_SHA256 as &_ });
                pair.sign(padding, &SystemRandom::new(), signed.as_bytes(), &mut signature).unwrap();
                signature
            }
            Pair::P256(pair) => pair.sign(&SystemRandom::new(), signed.as_bytes()).unwrap().as_ref().to_vec(),
            Pair::Ed25519(pair) => pair.sign(signed.as_bytes()).as_ref().to_vec(),
        };
        format!("{signed}.{}", URL_SAFE_NO_PAD.encode(signature))
    }
}

/// Puts the members of one object into another. A null takes the member out.
fn put(into: &mut Value, more: &Value) {
    let into: &mut Map<String, Value> = into.as_object_mut().unwrap();
    for (name, value) in more.as_object().into_iter().flatten() {
        if value.is_null() {
            into.remove(name)
        } else {
            into.insert(name.clone(), value.clone())
        };
    }
}

impl ProviderStandIn {
    pub const ABOUT: &str = "/.well-known/openid-configuration";
    pub const KEYS: &str = "/jwks";
    pub const TOKEN: &str = "/token";

    pub async fn start() -> Self {
        let has = Arc::new(Mutex::new(Has {
            keys: vec![SigningKey::new("ES256", "first")],
            codes: HashMap::new(),
            now: Box::new(|| SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs().cast_signed()),
            about: json!({}),
            jwks: json!({}),
            claims: json!({}),
            fails: HashMap::new(),
        }));
        let answers = Arc::clone(&has);
        let web = Web::start(None, move |asked: Asked| {
            let answers = Arc::clone(&answers);
            async move { answers.lock().unwrap_or_else(PoisonError::into_inner).answer(&asked) }
        });
        let web = web.await;
        Self { issuer: format!("http://{}", web.address), web, has }
    }

    /// What the file of the server has of it.
    pub fn configured(&self, id: &str, name: &str) -> Value {
        json!({ "id": id, "name": name, "issuer": self.issuer, "clientId": CLIENT, "clientSecret": SECRET, "mailProven": true })
    }

    /// Goes by another clock, of seconds since 1970.
    pub fn goes_by(&self, clock: impl Fn() -> i64 + Send + 'static) {
        self.has().now = Box::new(clock);
    }

    /// Signs with the first of these from now on, and shows all.
    pub fn signs_with(&self, keys: impl IntoIterator<Item = SigningKey>) {
        self.has().keys = keys.into_iter().collect();
    }

    /// Has this in its tokens from now on, besides the usual or in its place, and not what is null.
    pub fn claims(&self, claims: Value) {
        self.has().claims = claims;
    }

    /// The same for what it says of itself.
    pub fn is(&self, about: Value) {
        self.has().about = about;
    }

    /// The same for the list of its keys.
    pub fn shows(&self, keys: Value) {
        self.has().jwks = keys;
    }

    /// Answers this at a path, until it is mended.
    pub fn fails(&self, path: &str, how: fn() -> Reply) {
        self.has().fails.insert(path.to_owned(), how);
    }

    pub fn mends(&self, path: &str) {
        self.has().fails.remove(path);
    }

    /// How often it was asked at a path.
    pub fn asked(&self, path: &str) -> usize {
        self.web.asked().iter().filter(|asked| asked.path == path).count()
    }

    /// Somebody signs in at the page that the server sent them to. That is where their browser comes back to, without the
    /// server's name.
    pub fn sign_in(&self, page: &str, subject: &str) -> String {
        let (page, asked) = read_page(page);
        assert_eq!((&page[..], &asked["client_id"][..]), (&*format!("{}/authorize", self.issuer), CLIENT));
        assert_eq!([&asked["response_type"], &asked["scope"], &asked["code_challenge_method"]], ["code", "openid email", "S256"]);
        let mut has = self.has();
        let code = format!("code-{}-of-{subject}", has.codes.len());
        let [nonce, back, challenge] = ["nonce", "redirect_uri", "code_challenge"].map(|name| asked[name].clone());
        has.codes.insert(code.clone(), Code { subject: subject.to_owned(), nonce, back, challenge });
        come_back(&asked, &[("code", &code)])
    }

    /// The same for somebody who does not want to.
    pub fn refuse(&self, page: &str) -> String {
        come_back(&read_page(page).1, &[("error", "access_denied"), ("error_description", "They said no. https://elsewhere.example")])
    }

    fn has(&self) -> MutexGuard<'_, Has> {
        self.has.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The address of a page and what it was asked with.
fn read_page(page: &str) -> (String, HashMap<String, String>) {
    let mut page = Url::parse(page).unwrap();
    let asked = page.query_pairs().into_owned().collect();
    page.set_query(None);
    (page.into(), asked)
}

fn come_back(asked: &HashMap<String, String>, with: &[(&str, &str)]) -> String {
    let mut back = Url::parse(&asked["redirect_uri"]).unwrap();
    back.query_pairs_mut().append_pair("state", &asked["state"]).extend_pairs(with);
    format!("{}?{}", back.path(), back.query().unwrap())
}

impl Has {
    fn answer(&mut self, asked: &Asked) -> Reply {
        if let Some(fails) = self.fails.get(&asked.path) {
            return fails();
        }
        let issuer = format!("http://{}", asked.header("host").unwrap());
        let mut answer = match &*asked.path {
            ProviderStandIn::ABOUT => json!({
                "issuer": issuer, "authorization_endpoint": format!("{issuer}/authorize"), "token_endpoint": format!("{issuer}/token"), "jwks_uri": format!("{issuer}/jwks"),
                "id_token_signing_alg_values_supported": ["RS256", "PS256", "ES256", "EdDSA"],
            }),
            ProviderStandIn::KEYS => json!({ "keys": self.keys.iter().map(SigningKey::public).collect::<Vec<_>>() }),
            ProviderStandIn::TOKEN => match self.token(asked, &issuer) {
                Some(token) => json!({ "access_token": "nobody uses it", "token_type": "Bearer", "id_token": token }),
                None => return Reply::Answer { status: 400, headers: Vec::new(), body: br#"{"error":"invalid_grant"}"#.to_vec() },
            },
            _ => return Reply::status(404),
        };
        put(
            &mut answer,
            match &*asked.path {
                ProviderStandIn::ABOUT => &self.about,
                ProviderStandIn::KEYS => &self.jwks,
                _ => &Value::Null,
            },
        );
        Reply::ok(answer.to_string())
    }

    fn token(&mut self, asked: &Asked, issuer: &str) -> Option<String> {
        // Both are encoded as a form has them before they are put together (RFC 6749, 2.3.1).
        let client = STANDARD.encode(format!("{CLIENT}:made-up%3A+client%2Fsecret"));
        let form: HashMap<_, _> = parse(&asked.body).into_owned().collect();
        let is_right = asked.method == "POST" && asked.header("authorization") == Some(&*format!("Basic {client}")) && form["grant_type"] == "authorization_code";
        let Code { subject, nonce, back, challenge } = self.codes.remove(&form["code"]).filter(|_| is_right)?;
        if form["redirect_uri"] != back || URL_SAFE_NO_PAD.encode(digest(&SHA256, form["code_verifier"].as_bytes())) != challenge {
            return None;
        }
        let now = (self.now)();
        let mut claims = json!({ "iss": issuer, "aud": CLIENT, "sub": subject, "nonce": nonce, "iat": now, "exp": now + 300 });
        put(&mut claims, &self.claims);
        Some(self.keys[0].sign(&json!({}), &claims))
    }
}
