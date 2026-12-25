//! One identity provider, as this server speaks to it: OpenID Connect's authorization code flow with PKCE, for a client
//! that has a secret.
//!
//! It knows nothing of accounts. The browser goes to [`Provider::page`], and what it brings back tells
//! [`Provider::who`] who that is. What the provider says of itself, its addresses and its keys, is fetched when it is
//! needed and kept for a while.
//!
//! The addresses are those of whoever runs the server, whose provider may well be in their own network. So they need not
//! be public, as anybody else's have to be. The log says why something went wrong, in one word and never with anything
//! that the provider sent.

use std::fmt::Display;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use aws_lc_rs::digest::{SHA256, digest};
use axum::http::HeaderValue;
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde_json::Value;
use tilee_kit::Kit;
use tilee_kit::secrets::random;
use tilee_net::{Ask, Failure, Method, Net, StatusCode, Url, header};
use tilee_rules::email::EmailAddress;
use tilee_storage::Time;
use tilee_storage::joining::NewIdentity;
use tokio::sync::Mutex as Turns;
use url::form_urlencoded::{Serializer, byte_serialize};

use super::flows::Flow;
use super::settings::{Configured, is_reachable};
use super::token::{Expected, Keys, Token};

/// How long an answer may take, and how large it may be.
const WITHIN: Duration = Duration::from_secs(10);
const LARGEST: u64 = 64 * 1024;
/// How long what it says of itself is kept, and how long its keys.
const ABOUT_LIFE: Duration = Duration::from_secs(24 * 60 * 60);
const KEYS_LIFE: Duration = Duration::from_secs(60 * 60);
/// What is there already is asked for again at most so often.
const AGAIN_AFTER: Duration = Duration::from_secs(60);

/// It takes no code, or gives no token for it.
const NO_CODE: &str = "token_answer";

pub(super) struct Provider {
    configured: Configured,
    /// Where it sends a browser back to, which whoever runs the server has told it.
    back: String,
    kit: Arc<Kit>,
    net: Net,
    about: Kept<About>,
    keys: Kept<Keys>,
    /// Whether its last answer was one. Nobody knows before the first.
    answers: Mutex<Option<bool>>,
}

/// Why nobody was signed in. The log has more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Refused {
    /// It does not answer as a provider does. Later it may.
    Unreachable,
    /// What it said, or the browser brought, does not hold.
    Wrong,
}

/// Whoever signed in there.
#[derive(Debug)]
pub(super) struct Somebody {
    pub identity: NewIdentity,
    /// Their e-mail address, if the provider says that it is theirs and its word counts here.
    pub address: Option<EmailAddress>,
    /// When they proved to it who they are, if it says so.
    pub proved: Option<Time>,
}

/// What it says of itself (OpenID Connect Discovery 1.0).
struct About {
    page: Url,
    token: Url,
    keys: Url,
    algorithms: Vec<String>,
}

impl About {
    /// The issuer is compared letter by letter: with a slash more it is another one.
    fn read(json: &Value, issuer: &str) -> Result<Self, &'static str> {
        if json["issuer"] != issuer {
            return Err("discovery_issuer");
        }
        let is_here = issuer.starts_with("http:");
        let address = |name: &str| {
            let address = json[name].as_str().filter(|address| address.len() <= 2048 && !address.contains('#'));
            address.and_then(|address| Url::parse(address).ok()).filter(|url| is_reachable(url, is_here)).ok_or("discovery_endpoint")
        };
        let algorithms = json["id_token_signing_alg_values_supported"].as_array().ok_or("discovery")?;
        let algorithms = algorithms.iter().map(|name| name.as_str().map(str::to_owned)).collect::<Option<_>>().ok_or("discovery")?;
        Ok(Self { page: address("authorization_endpoint")?, token: address("token_endpoint")?, keys: address("jwks_uri")?, algorithms })
    }
}

impl Provider {
    pub fn new(configured: Configured, kit: &Arc<Kit>, net: &Net) -> Self {
        let back = format!("{}/api/signin/oidc/{}/callback", kit.settings.origin, configured.id);
        Self { configured, back, kit: Arc::clone(kit), net: net.clone(), about: Kept::new(ABOUT_LIFE), keys: Kept::new(KEYS_LIFE), answers: Mutex::default() }
    }

    pub fn id(&self) -> &str {
        &self.configured.id
    }

    /// As people know it.
    pub fn name(&self) -> &str {
        &self.configured.name
    }

    /// Whether an identity is one of this provider's. After its id or its issuer changed, an earlier one is not.
    pub fn knows(&self, provider: &str, issuer: &str) -> bool {
        provider == self.configured.id && issuer == self.configured.issuer
    }

    /// The page where somebody signs in for this flow. With `anew` it has them prove who they are even if they are signed in
    /// there.
    pub async fn page(&self, flow: &Flow, anew: bool) -> Result<Url, Refused> {
        let mut page = self.about().await?.page.clone();
        let challenge = URL_SAFE_NO_PAD.encode(digest(&SHA256, flow.verifier.as_bytes()));
        let mut asked = vec![
            ("response_type", "code"),
            ("client_id", &*self.configured.client),
            ("redirect_uri", &self.back),
            ("scope", "openid email"),
            ("state", &flow.state),
            ("nonce", &flow.nonce),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ];
        if anew {
            asked.extend([("prompt", "login"), ("max_age", "0")]);
        }
        // The address may have something of its own.
        let others = page.query_pairs().filter(|(name, _)| asked.iter().all(|(is, _)| is != name));
        let others: Vec<_> = others.map(|(name, value)| (name.into_owned(), value.into_owned())).collect();
        page.query_pairs_mut().clear().extend_pairs(others).extend_pairs(asked);
        Ok(page)
    }

    /// Who signed in, by the code with which the browser came back.
    pub async fn who(&self, flow: &Flow, code: &str) -> Result<Somebody, Refused> {
        let Configured { id, issuer, client, secret, proves_addresses, .. } = &self.configured;
        let about = self.about().await?;
        let form = [("grant_type", "authorization_code"), ("code", code), ("redirect_uri", &self.back), ("code_verifier", &flow.verifier)];
        let mut ask = Ask::post(about.token.clone(), "application/x-www-form-urlencoded", Serializer::new(String::new()).extend_pairs(form).finish());
        let encoded = |text: &str| byte_serialize(text.as_bytes()).collect::<String>();
        let basic = format!("Basic {}", STANDARD.encode(format!("{}:{}", encoded(client), encoded(secret))));
        ask.headers.insert(header::AUTHORIZATION, HeaderValue::try_from(basic).map_err(|_| self.wrong(NO_CODE))?);
        let answer = self.ask(ask).await?;

        let token = Token::read(answer["id_token"].as_str().ok_or_else(|| self.wrong(NO_CODE))?, &about.algorithms).map_err(|why| self.wrong(why))?;
        let mut keys = self.keys(false).await?;
        if keys.lack(&token) {
            keys = self.keys(true).await?;
        }
        let expected = Expected { issuer, client, nonce: &flow.nonce, now: self.kit.clock.now() };
        let said = token.check(&keys, &expected).map_err(|why| self.wrong(why))?;
        let identity = NewIdentity { id: format!("oi_{}", random::<12>()), provider: id.clone(), issuer: issuer.clone(), subject: said.subject };
        Ok(Somebody { identity, address: said.address.filter(|_| *proves_addresses), proved: said.proved })
    }

    async fn about(&self) -> Result<Arc<About>, Refused> {
        let fetch = async {
            let address = format!("{}/.well-known/openid-configuration", self.configured.issuer.strip_suffix('/').unwrap_or(&self.configured.issuer));
            let said = self.ask(Ask::get(Url::parse(&address).map_err(|_| self.wrong("discovery"))?)).await?;
            About::read(&said, &self.configured.issuer).map_err(|why| self.wrong(why))
        };
        self.about.get(self.kit.clock.now(), false, fetch).await
    }

    /// Its keys, `newer` ones if a token is from none of those that are there.
    async fn keys(&self, newer: bool) -> Result<Arc<Keys>, Refused> {
        let fetch = async {
            let said = self.ask(Ask::get(self.about().await?.keys.clone())).await?;
            Keys::read(&said).ok_or_else(|| self.wrong("jwks"))
        };
        self.keys.get(self.kit.clock.now(), newer, fetch).await
    }

    /// What it answers, which is JSON. Another answer is none, but for the refusal of a code, which anybody can make up.
    async fn ask(&self, ask: Ask) -> Result<Value, Refused> {
        let (is_code, tuning) = (ask.method == Method::POST, &self.kit.tuning);
        let most = usize::try_from(tuning.most("oidc-answer-bytes", LARGEST)).unwrap_or(usize::MAX);
        let answer = async {
            let answer = self.net.ask_configured(ask.with(header::ACCEPT, "application/json"), tuning.wait("oidc", WITHIN)).await?;
            Ok((answer.status, answer.bytes(most).await?))
        };
        let (status, body) = answer.await.map_err(|failure: Failure| match failure {
            Failure::Timeout { .. } => self.unreachable("timeout"),
            Failure::TooLarge { .. } => self.unreachable("too_large"),
            _ => self.unreachable("network"),
        })?;
        let answer = match status {
            StatusCode::OK => serde_json::from_slice(&body).map_err(|_| self.unreachable("not_json"))?,
            _ if status.is_redirection() => return Err(self.unreachable("redirect")),
            _ if status.is_client_error() && is_code => return Err(self.wrong(NO_CODE)),
            _ => return Err(self.unreachable("status")),
        };
        if self.now_answers(true) {
            self.kit.log.info("oidc.ready", &[("provider", &self.id())]);
        }
        Ok(answer)
    }

    fn unreachable(&self, why: &'static str) -> Refused {
        if self.now_answers(false) {
            self.kit.log.warn("oidc.unreachable", &[("provider", &self.id()), ("reason", &why)]);
        }
        Refused::Unreachable
    }

    fn wrong(&self, why: &'static str) -> Refused {
        let fields: [(&str, &dyn Display); 2] = [("provider", &self.id()), ("reason", &why)];
        // Anybody can bring a code that they made up.
        if why == NO_CODE {
            self.kit.log.seldom("oidc.refused", &fields)
        } else {
            self.kit.log.warn("oidc.refused", &fields)
        }
        Refused::Wrong
    }

    /// Notes whether it answers. True if that is new.
    fn now_answers(&self, answers: bool) -> bool {
        self.answers.lock().unwrap_or_else(PoisonError::into_inner).replace(answers) != Some(answers)
    }
}

/// Something that is fetched by one at a time while others wait for it. When it cannot be fetched again, what is there
/// stays in use.
struct Kept<T> {
    life: Duration,
    has: Turns<Has<T>>,
    /// How often it was fetched, or could not be.
    tries: AtomicU64,
}

struct Has<T> {
    it: Option<Arc<T>>,
    fetched: Time,
    /// When it was asked for last, whatever came of it.
    asked: Time,
    refused: Option<Refused>,
}

impl<T> Kept<T> {
    fn new(life: Duration) -> Self {
        Self { life, has: Turns::new(Has { it: None, fetched: Time(0), asked: Time(0), refused: None }), tries: AtomicU64::new(0) }
    }

    async fn get(&self, now: Time, newer: bool, fetch: impl Future<Output = Result<T, Refused>>) -> Result<Arc<T>, Refused> {
        let tries = self.tries.load(Ordering::Acquire);
        let mut has = self.has.lock().await;
        if let Some(it) = &has.it {
            let is_fresh = !newer && now < has.fetched + self.life;
            if is_fresh || now < has.asked + AGAIN_AFTER {
                return Ok(Arc::clone(it));
            }
        } else if let Some(refused) = has.refused
            && tries != self.tries.load(Ordering::Acquire)
        {
            // Somebody tried while this one waited.
            return Err(refused);
        }
        has.asked = now;
        match fetch.await {
            Ok(it) => (has.it, has.fetched) = (Some(Arc::new(it)), now),
            Err(refused) => has.refused = Some(refused),
        }
        self.tries.fetch_add(1, Ordering::Release);
        has.it.clone().ok_or(has.refused.unwrap_or(Refused::Unreachable))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde_json::json;
    use tempfile::TempDir;
    use tilee_kit::{Clock, Log, Tuning};
    use tilee_net::Parts;
    use tilee_stand_ins::{ProviderStandIn, Reply, SigningKey};

    use super::super::flows::Purpose;
    use super::*;

    /// What a provider that does not work answers.
    type Fault = fn() -> Reply;

    const NOW: Time = Time(1_798_099_200_000);
    const MINUTE: Duration = Duration::from_secs(60);
    const DAY: Duration = Duration::from_secs(24 * 60 * 60);
    const TOO_LARGE: Fault = || Reply::ok(format!("{{\"padding\":\"{}\"}}", "x".repeat(70_000)));

    /// A server's one provider.
    struct Bench {
        provider: Provider,
        stand_in: ProviderStandIn,
        log: Arc<Mutex<Vec<String>>>,
        _folder: TempDir,
    }

    impl Bench {
        async fn new() -> Self {
            let (stand_in, folder, clock, log) = (ProviderStandIn::start().await, tempfile::tempdir().unwrap(), Clock::new(), Arc::<Mutex<Vec<String>>>::default());
            clock.set(Some(NOW));
            let reads = clock.clone();
            stand_in.goes_by(move || reads.now().0 / 1000);
            let env: tilee_kit::settings::Env =
                [("MODE", "server"), ("DATA_DIR", folder.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example")].into_iter().collect();
            let (lines, waits) = (Arc::clone(&log), HashMap::from([("oidc".to_owned(), Duration::from_millis(300))]));
            let kit = Kit::open(&env, Tuning::trial(HashMap::new(), waits, HashMap::new()), clock, Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
            let (configured, file) = (stand_in.configured("example", "Example ID"), folder.path().join("oidc.json"));
            std::fs::write(&file, json!({ "providers": [configured] }).to_string()).unwrap();
            let env = [("OIDC_FILE", file.to_str().unwrap())].into_iter().collect();
            let configured = super::super::settings::read(&env, &kit.settings.origin).unwrap_or_else(|why| panic!("{}", why.0)).remove(0);
            Self { provider: Provider::new(configured, &kit, &Net::new(Parts::default()).unwrap()), stand_in, log, _folder: folder }
        }

        /// Somebody signs in there and comes back: who they are here.
        async fn signs_in(&self) -> Result<String, Refused> {
            let flow = Flow::new("example", Purpose::SignIn { invite: None });
            let page = self.provider.page(&flow, false).await?;
            let back = self.stand_in.sign_in(page.as_str(), "subject-of-anna");
            self.provider.who(&flow, back.split_once("&code=").unwrap().1).await.map(|somebody| somebody.identity.subject)
        }

        fn later(&self, how_long: Duration) {
            self.provider.kit.clock.move_by(i64::try_from(how_long.as_millis()).unwrap());
        }

        /// What the log has since this was asked last.
        fn log(&self) -> Vec<String> {
            let lines = std::mem::take(&mut *self.log.lock().unwrap());
            lines.iter().map(|line| line.split_whitespace().skip(2).collect::<Vec<_>>().join(" ")).filter(|line| line.starts_with("oidc.")).collect()
        }

        fn asked(&self) -> [usize; 3] {
            [ProviderStandIn::ABOUT, ProviderStandIn::KEYS, ProviderStandIn::TOKEN].map(|path| self.stand_in.asked(path))
        }
    }

    fn anna() -> Result<String, Refused> {
        Ok("subject-of-anna".to_owned())
    }

    #[tokio::test]
    async fn the_page_has_what_a_provider_needs_to_know() {
        let bench = Bench::new().await;
        bench.stand_in.is(json!({ "authorization_endpoint": format!("{}/authorize?tenant=a%26b&state=own", bench.stand_in.issuer) }));
        let flow = Flow { verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk".into(), ..Flow::new("example", Purpose::SignIn { invite: None }) };
        let asked = |page: Url| page.query_pairs().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>();
        let page = asked(bench.provider.page(&flow, false).await.unwrap());
        assert_eq!(
            page,
            [
                "tenant=a&b",
                "response_type=code",
                "client_id=tilee-example-org",
                "redirect_uri=https://tilee.example/api/signin/oidc/example/callback",
                "scope=openid email",
                &format!("state={}", flow.state),
                &format!("nonce={}", flow.nonce),
                // The one of RFC 7636, appendix B.
                "code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                "code_challenge_method=S256",
            ]
        );
        assert_eq!(asked(bench.provider.page(&flow, true).await.unwrap())[page.len()..], ["prompt=login", "max_age=0"]);
    }

    #[tokio::test]
    async fn a_code_tells_once_who_somebody_is() {
        let bench = Bench::new().await;
        bench.stand_in.claims(json!({ "email": "Anna@example.org", "email_verified": true, "auth_time": NOW.0 / 1000 }));
        let flow = Flow::new("example", Purpose::SignIn { invite: None });
        let back = bench.stand_in.sign_in(bench.provider.page(&flow, false).await.unwrap().as_str(), "subject-of-anna");
        let code = back.split_once("&code=").unwrap().1;
        let Somebody { identity, address, proved } = bench.provider.who(&flow, code).await.unwrap();
        assert_eq!((&*identity.provider, &*identity.issuer, &*identity.subject), ("example", &*bench.stand_in.issuer, "subject-of-anna"));
        assert!(identity.id.starts_with("oi_") && identity.id.len() == 19);
        assert_eq!((address.map(|address| address.to_string()).as_deref(), proved), (Some("Anna@example.org"), Some(NOW)));
        for code in [code, "one-that-somebody-made-up"] {
            assert_eq!(bench.provider.who(&flow, code).await.err(), Some(Refused::Wrong));
        }
        // That says nothing of whether the provider answers.
        assert_eq!(bench.log(), ["oidc.ready provider=example", "oidc.refused provider=example reason=token_answer"]);
        assert_eq!(bench.asked(), [1, 1, 3]);
    }

    #[tokio::test]
    async fn a_token_that_does_not_hold_signs_nobody_in_and_the_log_says_why() {
        let bench = Bench::new().await;
        for (claims, why) in [(json!({ "nonce": "another" }), "nonce"), (json!({ "aud": "another" }), "aud"), (json!({ "exp": 1 }), "exp")] {
            bench.stand_in.claims(claims);
            assert_eq!((bench.signs_in().await, bench.log().pop()), (Err(Refused::Wrong), Some(format!("oidc.refused provider=example reason={why}"))));
        }
        bench.stand_in.claims(json!({}));
        assert_eq!(bench.signs_in().await, anna());
    }

    #[tokio::test]
    async fn what_it_says_of_itself_is_kept_for_a_day_and_longer_while_it_cannot_be_asked() {
        let bench = Bench::new().await;
        bench.stand_in.is(json!({ "id_token_signing_alg_values_supported": ["RS256"] }));
        assert_eq!((bench.signs_in().await, bench.log().pop()), (Err(Refused::Wrong), Some("oidc.refused provider=example reason=alg".into())));
        bench.stand_in.is(json!({}));
        bench.later(DAY - Duration::from_millis(1));
        assert_eq!((bench.signs_in().await, bench.asked()[0]), (Err(Refused::Wrong), 1));
        bench.later(Duration::from_millis(1));
        assert_eq!((bench.signs_in().await, bench.asked()[0]), (anna(), 2));
        // It fails, and is asked again after a minute.
        bench.later(DAY);
        bench.stand_in.fails(ProviderStandIn::ABOUT, || Reply::status(500));
        assert_eq!((bench.signs_in().await, bench.signs_in().await, bench.asked()[0]), (anna(), anna(), 3));
        bench.later(MINUTE);
        bench.stand_in.mends(ProviderStandIn::ABOUT);
        bench.stand_in.is(json!({ "issuer": "https://elsewhere.example.org" }));
        bench.log();
        assert_eq!((bench.signs_in().await, bench.signs_in().await, bench.asked()[0]), (anna(), anna(), 4));
        assert_eq!(bench.log(), ["oidc.refused provider=example reason=discovery_issuer"]);
    }

    #[tokio::test]
    async fn its_keys_are_kept_for_an_hour_and_asked_for_when_there_is_a_new_one() {
        let bench = Bench::new().await;
        assert_eq!((bench.signs_in().await, bench.asked()[1]), (anna(), 1));
        bench.later(59 * MINUTE);
        assert_eq!((bench.signs_in().await, bench.asked()[1]), (anna(), 1));
        // One that is not among them, for which it is asked once a minute.
        bench.stand_in.signs_with([SigningKey::new("ES256", "second")]);
        assert_eq!((bench.signs_in().await, bench.asked()[1]), (anna(), 2));
        bench.stand_in.signs_with([SigningKey::new("ES256", "third")]);
        assert_eq!((bench.signs_in().await, bench.asked()[1]), (Err(Refused::Wrong), 2));
        assert_eq!(bench.log().pop().unwrap(), "oidc.refused provider=example reason=kid");
        bench.later(MINUTE);
        assert_eq!((bench.signs_in().await, bench.asked()[1]), (anna(), 3));
        // Those that are there stay in use when it does not give any.
        bench.later(60 * MINUTE);
        bench.stand_in.fails(ProviderStandIn::KEYS, || Reply::status(500));
        assert_eq!((bench.signs_in().await, bench.signs_in().await, bench.asked()[1]), (anna(), anna(), 4));
        bench.later(MINUTE);
        bench.stand_in.mends(ProviderStandIn::KEYS);
        bench.stand_in.shows(json!({ "keys": "none" }));
        assert_eq!((bench.signs_in().await, bench.asked()[1]), (anna(), 5));
        assert_eq!(bench.log().pop().unwrap(), "oidc.refused provider=example reason=jwks");
    }

    #[tokio::test]
    async fn one_that_does_not_answer_as_a_provider_does_is_unreachable_until_it_does() {
        let bench = Bench::new().await;
        let ways: [(Fault, &str); 6] = [
            (|| Reply::Silence, "timeout"),
            (|| Reply::Raw(b"nothing that is HTTP\r\n\r\n".to_vec()), "network"),
            (|| Reply::status(302).with("location", "http://127.0.0.1/elsewhere"), "redirect"),
            (TOO_LARGE, "too_large"),
            (|| Reply::status(404), "status"),
            (|| Reply::ok("<html>"), "not_json"),
        ];
        for (at, (how, why)) in ways.into_iter().enumerate() {
            bench.stand_in.fails(ProviderStandIn::ABOUT, how);
            assert_eq!([bench.signs_in().await, bench.signs_in().await], [Err(Refused::Unreachable), Err(Refused::Unreachable)], "{why}");
            assert_eq!(bench.asked()[0], 2 * at + 2);
            // Said once, however often it is asked and whatever else is wrong with it then.
            assert_eq!(bench.log(), if at == 0 { vec![format!("oidc.unreachable provider=example reason={why}")] } else { vec![] });
        }
        bench.stand_in.mends(ProviderStandIn::ABOUT);
        assert_eq!((bench.signs_in().await, bench.log()), (anna(), vec!["oidc.ready provider=example".to_owned()]));
        bench.stand_in.fails(ProviderStandIn::TOKEN, || Reply::status(500));
        assert_eq!((bench.signs_in().await, bench.log()), (Err(Refused::Unreachable), vec!["oidc.unreachable provider=example reason=status".to_owned()]));
        assert_eq!(bench.stand_in.asked("/elsewhere"), 0);
    }

    #[tokio::test]
    async fn those_who_come_while_it_is_asked_wait_for_that_answer() {
        let bench = Bench::new().await;
        let flow = Flow::new("example", Purpose::SignIn { invite: None });
        let page = || bench.provider.page(&flow, false);
        bench.stand_in.fails(ProviderStandIn::ABOUT, || Reply::Silence);
        let (one, two, three) = tokio::join!(page(), page(), page());
        assert!([one, two, three].iter().all(|page| *page == Err(Refused::Unreachable)));
        assert_eq!(bench.asked()[0], 1);
        bench.stand_in.mends(ProviderStandIn::ABOUT);
        let (one, two, three) = tokio::join!(page(), page(), page());
        assert!(one.is_ok() && two.is_ok() && three.is_ok());
        assert_eq!(bench.asked()[0], 2);
    }

    #[test]
    fn nothing_that_it_says_sends_the_server_anywhere_in_plain() {
        let about = |change: Value| {
            let mut about = json!({
                "issuer": "https://id.example.org", "authorization_endpoint": "https://id.example.org/authorize", "token_endpoint": "https://token.example.org/",
                "jwks_uri": "https://id.example.org/jwks", "id_token_signing_alg_values_supported": ["RS256"],
            });
            about.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
            about
        };
        let read = |change: Value| About::read(&about(change), "https://id.example.org").err();
        assert_eq!(read(json!({})), None);
        for (name, address) in [
            ("authorization_endpoint", json!("http://id.example.org/authorize")),
            ("token_endpoint", json!("http://127.0.0.1/token")),
            ("jwks_uri", json!("http://localhost/jwks")),
            ("jwks_uri", json!("https://id.example.org/jwks#a")),
            ("token_endpoint", json!("https://a:b@id.example.org/token")),
            ("token_endpoint", json!(format!("https://id.example.org/{}", "a".repeat(2048)))),
            ("token_endpoint", json!("file:///etc/passwd")),
            ("token_endpoint", json!(null)),
        ] {
            assert_eq!(read(json!({ name: address })), Some("discovery_endpoint"), "{name} {address}");
        }
        for issuer in [json!("https://id.example.org/"), json!(null)] {
            assert_eq!(read(json!({ "issuer": issuer })), Some("discovery_issuer"));
        }
        for algorithms in [json!("RS256"), json!([1]), json!(null)] {
            assert_eq!(read(json!({ "id_token_signing_alg_values_supported": algorithms })), Some("discovery"));
        }
    }
}
