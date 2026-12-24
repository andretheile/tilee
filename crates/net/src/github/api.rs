//! One request to GitHub's REST API, as our app or with a token that it has for the repository. What leaves this file has
//! neither the app's key nor a token in it: what is told is a [`RepositoryFailure`].

use std::path::PathBuf;
use std::time::Duration;

use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{RSA_PKCS1_SHA256, RsaKeyPair};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use bytes::Bytes;
use hyper::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue, USER_AGENT};
use hyper::{Method, StatusCode};
use serde_json::{Value, json};
use tilee_clock::{Clock, Time};
use tilee_rules::text;
use tokio::sync::Mutex;
use tokio_rustls::rustls::pki_types::PrivateKeyDer;
use tokio_rustls::rustls::pki_types::pem::PemObject as _;
use url::Url;

use crate::connect::{Net, code_of};
use crate::request::{Ask, Failure};

/// The most of an answer.
const ANSWER_MOST: usize = 1024 * 1024;
/// The same of the list of everything in the repository.
const LIST_MOST: usize = 4 * ANSWER_MOST;
/// How many seconds one request may take.
const PATIENCE: u32 = 15;
/// A token that ends sooner than this is not used any more.
const RENEWED: Duration = Duration::from_mins(5);
/// How much of GitHub's own words is told.
const WORDS_MOST: usize = 200;

/// Which app asks, and for which repository.
pub struct AppSettings {
    /// The app's number.
    pub app: String,
    /// The file with its private key.
    pub key_file: PathBuf,
    /// Where the API is, or its stand-in.
    pub url: Url,
    pub owner: String,
    pub name: String,
}

/// The file has no private key of an app.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct NoKey(&'static str);

/// Why something was not done at the repository. It never holds a key or a token.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{code}{}{}{}{detail}", if .status.is_some() { " " } else { "" }, .status.map(|status| status.to_string()).unwrap_or_default(), if .detail.is_empty() { "" } else { " " })]
pub struct RepositoryFailure {
    /// One word for programs. `token`: GitHub did not take the app's key or token, or the app may not do that;
    /// `repository`: it is not there, or the app is not installed on it.
    pub code: &'static str,
    pub status: Option<u16>,
    /// GitHub's own words on one line, or the system's name for why.
    pub detail: String,
}

impl RepositoryFailure {
    pub(super) fn new(code: &'static str, status: impl Into<Option<u16>>, detail: impl Into<String>) -> Self {
        Self { code, status: status.into(), detail: detail.into() }
    }

    /// An answer that is not one of the API's.
    pub(super) fn invalid() -> Self {
        Self::new("invalid", None, "")
    }

    /// Whether nothing works for the app as things are, and not this one request alone.
    #[must_use]
    pub fn is_of_the_app(&self) -> bool {
        matches!(self.code, "token" | "repository")
    }

    fn of(failure: &Failure) -> Self {
        match failure {
            Failure::Connect { why, .. } | Failure::Tls { why, .. } => Self::new("network", None, *why),
            Failure::Timeout { .. } | Failure::TooLarge { .. } => Self::new(failure.code(), None, ""),
            _ => Self::new("network", None, failure.code()),
        }
    }
}

type Result<T> = std::result::Result<T, RepositoryFailure>;

pub(super) struct Api {
    pub settings: AppSettings,
    net: Net,
    clock: Clock,
    held: Mutex<Option<Token>>,
}

/// A token for the repository, which is in memory only.
#[derive(Clone)]
pub(super) struct Token {
    secret: String,
    ends: Time,
    /// Whether it may change what is there, and propose changes.
    pub can_write: bool,
}

/// What is asked below the repository's address.
pub(super) struct About<'a> {
    pub method: Method,
    /// Its path; a `/` in a part of it is one of the path as well.
    pub path: &'a [&'a str],
    pub query: &'a [(&'a str, &'a str)],
    pub body: Option<Value>,
    /// Answers that are none of the good ones, and that the caller knows how to read.
    pub also: &'a [u16],
}

impl<'a> About<'a> {
    pub fn get(path: &'a [&'a str]) -> Self {
        Self { method: Method::GET, path, query: &[], body: None, also: &[] }
    }

    pub fn send(method: Method, path: &'a [&'a str], body: Value) -> Self {
        Self { method, body: Some(body), ..Self::get(path) }
    }

    pub fn with(self, query: &'a [(&'a str, &'a str)]) -> Self {
        Self { query, ..self }
    }

    /// With answers that are read too, though they are none of the good ones.
    pub fn or(self, also: &'a [u16]) -> Self {
        Self { also, ..self }
    }
}

/// An answer: its status, and its JSON or null.
pub(super) struct Came {
    pub status: u16,
    pub json: Value,
}

impl Api {
    pub fn new(settings: AppSettings, net: Net, clock: Clock) -> std::result::Result<Self, NoKey> {
        let api = Self { settings, net, clock, held: Mutex::default() };
        api.key()?;
        Ok(api)
    }

    /// Asks something of the repository with a token for it. When GitHub ended that before its time, there is a new one.
    pub async fn ask(&self, about: About<'_>) -> Result<Came> {
        let Token { secret, .. } = self.token().await?;
        let came = self.send(&about, &self.repository(about.path), &secret).await;
        if came.as_ref().err().and_then(|failure| failure.status) != Some(StatusCode::UNAUTHORIZED.as_u16()) {
            return came;
        }
        self.held.lock().await.take_if(|held| held.secret == secret);
        self.send(&about, &self.repository(about.path), &self.token().await?.secret).await
    }

    /// What the app is called at GitHub.
    pub async fn slug(&self) -> Result<String> {
        let came = self.send(&About::get(&[]), &self.at(&["app"]), &self.pass()?).await?;
        let is_slug = |slug: &&str| (1..=100).contains(&slug.len()) && !slug.starts_with('-') && slug.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-'));
        came.json["slug"].as_str().filter(is_slug).map(str::to_owned).ok_or_else(RepositoryFailure::invalid)
    }

    /// The token that is held while it is good for some minutes more, or a new one. Whoever comes meanwhile waits for it.
    pub async fn token(&self) -> Result<Token> {
        let mut held = self.held.lock().await;
        if let Some(token) = held.as_ref().filter(|token| token.ends > self.clock.now() + RENEWED) {
            return Ok(token.clone());
        }
        let token = self.new_token().await?;
        *held = Some(token.clone());
        Ok(token)
    }

    /// A token for this repository alone, and for nothing but its contents and its pull requests.
    async fn new_token(&self) -> Result<Token> {
        let AppSettings { owner, name, .. } = &self.settings;
        let found = self.send(&About::get(&[]).or(&[404]), &self.repository(&["installation"]), &self.pass()?).await?;
        if found.status == 404 {
            return Err(RepositoryFailure::new("repository", 404, format!("the App is not installed on {owner}/{name}, or the repository is not there")));
        }
        let id = found.json["id"].as_u64().ok_or_else(RepositoryFailure::invalid)?;
        let wanted = json!({ "repositories": [name], "permissions": { "contents": "write", "pull_requests": "write" } });
        let made = self.send(&About::send(Method::POST, &[], wanted), &self.at(&["app", "installations", &id.to_string(), "access_tokens"]), &self.pass()?).await?.json;
        // How long a token is, GitHub decides. This only refuses what is none at all.
        let is_token = |token: &&str| (20..=4096).contains(&token.len()) && token.bytes().all(in_token);
        let secret = made["token"].as_str().filter(is_token).ok_or_else(RepositoryFailure::invalid)?.to_owned();
        let ends = made["expires_at"].as_str().and_then(|time| time.parse().ok()).ok_or_else(RepositoryFailure::invalid)?;
        let may_write = |what: &str| made["permissions"][what] == "write";
        Ok(Token { secret, ends, can_write: may_write("contents") && may_write("pull_requests") })
    }

    /// What the app shows for itself: a JWT that holds for some minutes, signed with the key that is in the file now.
    fn pass(&self) -> Result<String> {
        let unreadable = |_| RepositoryFailure::new("token", None, "the App's private key cannot be read from its file");
        let key = self.key().map_err(unreadable)?;
        let now = self.clock.now().0 / 1000;
        let part = |value: Value| URL_SAFE_NO_PAD.encode(value.to_string());
        // GitHub's clock may be a little behind.
        let said = format!("{}.{}", part(json!({ "alg": "RS256", "typ": "JWT" })), part(json!({ "iat": now - 60, "exp": now + 9 * 60, "iss": self.settings.app })));
        let mut signature = vec![0; key.public_modulus_len()];
        key.sign(&RSA_PKCS1_SHA256, &SystemRandom::new(), said.as_bytes(), &mut signature).expect("a key that was read can sign");
        Ok(format!("{said}.{}", URL_SAFE_NO_PAD.encode(signature)))
    }

    fn key(&self) -> std::result::Result<RsaKeyPair, NoKey> {
        let text = std::fs::read(&self.settings.key_file).map_err(|error| NoKey(code_of(&error)))?;
        let key = match PrivateKeyDer::from_pem_slice(&text) {
            Ok(PrivateKeyDer::Pkcs1(key)) => RsaKeyPair::from_der(key.secret_pkcs1_der()).ok(),
            Ok(PrivateKeyDer::Pkcs8(key)) => RsaKeyPair::from_pkcs8(key.secret_pkcs8_der()).ok(),
            _ => None,
        };
        key.ok_or(NoKey("not a key"))
    }

    fn at(&self, path: &[&str]) -> Url {
        let mut url = self.settings.url.clone();
        if let Ok(mut parts) = url.path_segments_mut() {
            parts.clear().extend(path.iter().flat_map(|part| part.split('/')));
        }
        url
    }

    fn repository(&self, path: &[&str]) -> Url {
        self.at(&[&["repos", &self.settings.owner, &self.settings.name], path].concat())
    }

    async fn send(&self, about: &About<'_>, url: &Url, secret: &str) -> Result<Came> {
        let mut url = url.clone();
        if !about.query.is_empty() {
            url.query_pairs_mut().extend_pairs(about.query);
        }
        let mut headers = HeaderMap::from_iter([
            (ACCEPT, HeaderValue::from_static("application/vnd.github+json")),
            (HeaderName::from_static("x-github-api-version"), HeaderValue::from_static("2022-11-28")),
            (USER_AGENT, HeaderValue::from_static("Tilee-gallery/1")),
            (AUTHORIZATION, HeaderValue::try_from(format!("Bearer {secret}")).map_err(|_| RepositoryFailure::invalid())?),
        ]);
        let body = about.body.as_ref().map_or_else(Bytes::new, |body| {
            headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
            body.to_string().into()
        });
        let is_list = about.query.contains(&("recursive", "1"));
        let ask = Ask { method: about.method.clone(), url, headers, body };
        let answer = self.net.ask_configured(ask, self.net.seconds(PATIENCE)).await.map_err(|failure| RepositoryFailure::of(&failure))?;
        let status = answer.status.as_u16();
        // Nothing that an answer names is ever asked.
        if answer.status.is_redirection() {
            return Err(RepositoryFailure::new("redirect", status, ""));
        }
        let with_status = |failure: Failure| RepositoryFailure { status: Some(status), ..RepositoryFailure::of(&failure) };
        let is_good = answer.status.is_success() || about.also.contains(&status);
        let bytes = answer.bytes(if is_list { LIST_MOST } else { ANSWER_MOST }).await.map_err(with_status)?;
        let json = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).map_err(|_| RepositoryFailure::new("invalid", status, ""))? };
        if is_good {
            return Ok(Came { status, json });
        }
        let words = without_secrets(json["message"].as_str().unwrap_or_default(), secret);
        let is_of_token = status == 401 || (status == 403 && !words.to_ascii_lowercase().contains("rate limit"));
        Err(RepositoryFailure::new(if is_of_token { "token" } else { "status" }, status, words))
    }
}

fn in_token(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-')
}

/// GitHub's words on one line, without `secret` and without anything else that looks like a token or a key.
pub(super) fn without_secrets(words: &str, secret: &str) -> String {
    const TOKENS: [&str; 7] = ["github_pat_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "eyJ"];
    const KEY: &str = "-----BEGIN ";
    const KEY_ENDS: &str = "-----END ";
    let mut clean = String::new();
    let mut rest = words;
    while let Some((before, key)) = rest.split_once(KEY) {
        clean += before;
        clean += "[key]";
        // A key whose end is missing goes on to the end.
        rest = key.split_once(KEY_ENDS).and_then(|(_, end)| end.split_once("-----")).map_or("", |(_, after)| after);
    }
    clean += rest;
    let hidden = |piece: &str| {
        let word = piece.trim_end_matches(|c: char| !c.is_ascii() || !in_token(c as u8));
        let is_secret = (!secret.is_empty() && word.contains(secret)) || TOKENS.iter().any(|begins| word.find(begins).is_some_and(|at| word.len() - at >= begins.len() + 10));
        if is_secret { format!("[token]{}", &piece[word.len()..]) } else { piece.to_owned() }
    };
    let clean: String = clean.split_inclusive(|c: char| !c.is_ascii() || !in_token(c as u8)).map(hidden).collect();
    text::first(text::trim(&text::spaced(&clean, text::is_control_or_invisible)), WORDS_MOST).to_owned()
}
