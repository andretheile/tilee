//! Mail handed to a stand-in relay: both ways to begin TLS, both ways to log in, what arrives, and every way
//! in which a relay fails.

use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};

use tempfile::TempDir;
use tilee_net::{Against, Mail, MailFailure, Net, Parts, Relay, RelayAnswer, RelaySettings, RelayTls, Sender};
use tilee_rules::email::EmailAddress;
use tilee_stand_ins::{Certificate, Fault, RELAY_PASSWORD, RELAY_USER, RelayStandIn};

const FROM: &str = "no-reply@example.org";
const TEXT: &str =
    "Hallo,\n\n.a line that starts with a dot\nÜmlaute und ein sehr langer Satz, der weit über sechsundsiebzig Zeichen hinausgeht, damit er umgebrochen werden muss.\n";

struct World {
    stand_in: RelayStandIn,
    settings: RelaySettings,
    relay: Relay,
    _folder: TempDir,
}

impl World {
    async fn new() -> Self {
        let certificate = Certificate::of(&["127.0.0.1"]);
        Self::with(RelayStandIn::start(&certificate).await, RelayTls::StartTls, &[&certificate])
    }

    fn with(stand_in: RelayStandIn, tls: RelayTls, trusted: &[&Certificate]) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let password_file = folder.path().join("password");
        fs::write(&password_file, format!("{RELAY_PASSWORD}\n")).unwrap();
        let settings = RelaySettings {
            host: "127.0.0.1".into(),
            port: stand_in.address.port(),
            tls,
            user: RELAY_USER.into(),
            password_file,
            from: Sender::parse(&format!("Tilee <{FROM}>")).unwrap(),
            client_name: "board.example.org".into(),
        };
        let authorities = trusted.iter().map(|certificate| certificate.pem()).collect();
        let relay = Relay::new(settings.clone(), Net::new(Parts { authorities, ..Parts::default() }).unwrap()).unwrap();
        Self { stand_in, settings, relay, _folder: folder }
    }

    async fn send(&self, to: &str) -> Result<RelayAnswer, MailFailure> {
        let date = UNIX_EPOCH + Duration::from_secs(1_795_776_120);
        let mail = Mail { to: &EmailAddress::read(to).unwrap(), subject: "1234 5678 ist dein Code für Tilee", text: TEXT, date };
        self.relay.send(&mail, async {}).await
    }

    async fn failure(&self) -> String {
        self.send("anna@example.org").await.unwrap_err().to_string()
    }
}

#[tokio::test]
async fn a_mail_arrives_as_it_was_written() {
    let world = World::new().await;
    let answer = world.send("Anna@example.org").await.unwrap();
    assert_eq!((&answer.code[..], answer.words), ("250 2.0.0", vec!["250 2.0.0 Ok: queued as 4F1A".to_owned()]));

    let [mail] = &world.stand_in.mails_once(1).await[..] else { panic!("one mail") };
    assert_eq!((&mail.from[..], &mail.to[..], mail.method, &mail.client_name[..]), (FROM, "Anna@example.org", "PLAIN", "board.example.org"));
    assert_eq!(mail.subject, "1234 5678 ist dein Code für Tilee");
    assert_eq!(mail.text.trim_end(), TEXT.trim_end());
    assert!(mail.raw.lines().all(|line| line.len() <= 76));
    for (name, value) in [
        ("from", "Tilee <no-reply@example.org>"),
        ("to", "<Anna@example.org>"),
        ("content-type", "text/plain; charset=utf-8"),
        ("content-transfer-encoding", "quoted-printable"),
        ("auto-submitted", "auto-generated"),
        ("date", "Fri, 27 Nov 2026 10:42:00 +0000"),
    ] {
        assert_eq!(mail.headers.get(name).map(String::as_str), Some(value));
    }
    assert!(mail.headers["message-id"].ends_with("@example.org>"));
    assert!(!mail.headers.contains_key("reply-to"));
    assert_eq!((world.stand_in.connections(), world.stand_in.logins(), world.stand_in.logins_in_plain()), (1, 1, 0));
}

#[tokio::test]
async fn tls_from_the_first_byte_and_the_older_login() {
    let certificate = Certificate::of(&["127.0.0.1"]);
    let tls = World::with(RelayStandIn::start_with_tls(&certificate).await, RelayTls::FromTheStart, &[&certificate]);
    tls.send("ben@example.com").await.unwrap();
    assert_eq!(tls.stand_in.mails()[0].to, "ben@example.com");

    let login = World::with(RelayStandIn::start_with_login(&certificate).await, RelayTls::StartTls, &[&certificate]);
    login.send("ben@example.com").await.unwrap();
    assert_eq!(login.stand_in.mails()[0].method, "LOGIN");
}

#[tokio::test]
async fn a_login_alone_sends_nothing_and_reads_the_password_each_time() {
    let world = World::new().await;
    world.relay.check().await.unwrap();
    assert_eq!((world.stand_in.logins(), world.stand_in.mails().len()), (1, 0));

    fs::write(&world.settings.password_file, "another").unwrap();
    assert_eq!(world.failure().await, "auth 535 5.7.8");
    fs::write(&world.settings.password_file, "\n").unwrap();
    assert_eq!(world.failure().await, "auth password_file_empty");
    fs::remove_file(&world.settings.password_file).unwrap();
    assert_eq!(world.failure().await, "auth password_file_ENOENT");
    // Without a password nobody is bothered.
    assert_eq!(world.stand_in.connections(), 2);
}

#[tokio::test]
async fn nothing_is_said_in_plain_but_the_wish_for_tls() {
    let world = World::new().await;
    for (fault, said) in [(Fault::NoStartTls, "starttls no_starttls"), (Fault::StartTls, "starttls 454 4.7.0")] {
        world.stand_in.fail(fault);
        assert_eq!(world.failure().await, said);
    }
    // Read together with the reply it is seen there. Read later it is no TLS.
    world.stand_in.fail(Fault::Injected);
    let said = world.failure().await;
    assert!(["starttls data_before_tls", "tls ERR_SSL_PROTOCOL_ERROR"].contains(&&said[..]), "{said}");
    assert_eq!((world.stand_in.logins(), world.stand_in.logins_in_plain(), world.stand_in.mails().len()), (0, 0, 0));
}

#[tokio::test]
async fn a_relay_proves_who_it_is() {
    let (own, other, expired) = (Certificate::of(&["127.0.0.1"]), Certificate::of(&["relay.example.net"]), Certificate::expired(&["127.0.0.1"]));
    let untrusted = World::with(RelayStandIn::start(&own).await, RelayTls::StartTls, &[]);
    let misnamed = World::with(RelayStandIn::start_with_tls(&other).await, RelayTls::FromTheStart, &[&other]);
    let old = World::with(RelayStandIn::start(&expired).await, RelayTls::StartTls, &[&expired]);
    for (world, said) in [(&untrusted, "tls UNABLE_TO_GET_ISSUER_CERT_LOCALLY"), (&misnamed, "tls ERR_TLS_CERT_ALTNAME_INVALID"), (&old, "tls CERT_HAS_EXPIRED")] {
        assert_eq!(world.failure().await, said);
        assert_eq!(world.stand_in.logins(), 0);
    }
}

#[tokio::test]
async fn a_failure_says_the_step_and_the_code_and_whom_it_is_about() {
    let world = World::new().await;
    for (fault, said, about) in [
        (Fault::Greeting, "greeting 554 5.3.2", Against::Relay),
        (Fault::Close, "ehlo ECONNRESET", Against::Relay),
        (Fault::Endless, "greeting reply_too_long", Against::Relay),
        (Fault::Auth, "auth 535 5.7.8", Against::Relay),
        (Fault::NoAuth, "auth no_auth_method", Against::Relay),
        (Fault::Mail, "mail 550 5.7.1", Against::Mail),
        (Fault::Rcpt, "rcpt 550 5.1.1", Against::Recipient),
        (Fault::RcptLater, "rcpt 450 4.2.1", Against::Mail),
        (Fault::Message, "message 554 5.7.1", Against::Mail),
        (Fault::MessageLater, "message 451 4.3.0", Against::Mail),
    ] {
        world.stand_in.fail(fault);
        let failure = world.send("anna@example.org").await.unwrap_err();
        assert_eq!((&failure.to_string()[..], failure.against), (said, about), "{fault:?}");
        // The relay's own words hold the address, and are apart from what a log writes.
        assert_eq!(fault == Fault::Rcpt, failure.answer.words.concat().contains("anna@example.org"));
    }
    assert!(world.stand_in.mails().is_empty());
}

#[tokio::test]
async fn before_the_relay_may_have_a_mail_the_caller_hears_of_it() {
    let world = World::new().await;
    let to = EmailAddress::read("anna@example.org").unwrap();
    let mail = Mail { to: &to, subject: "Hello", text: "Hello", date: UNIX_EPOCH };
    let heard = AtomicUsize::new(0);
    let hears = || async {
        assert_eq!(world.stand_in.mails().len(), heard.fetch_add(1, Ordering::SeqCst));
    };
    world.relay.send(&mail, hears()).await.unwrap();
    // A mail that was refused before that was never there.
    world.stand_in.fail(Fault::Rcpt);
    world.relay.send(&mail, hears()).await.unwrap_err();
    assert_eq!(heard.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn sending_nothing_takes_as_long_as_a_mail() {
    let world = World::new().await;
    world.stand_in.slow(Duration::from_millis(400));
    world.send("anna@example.org").await.unwrap();
    let began = Instant::now();
    world.relay.send_nothing().await.unwrap();
    assert!(began.elapsed() >= Duration::from_millis(400));
    assert_eq!((world.stand_in.logins(), world.stand_in.mails().len()), (2, 1));
}

#[tokio::test]
async fn a_relay_that_is_silent_or_not_there() {
    let mut world = World::new().await;
    let certificate = Certificate::of(&["127.0.0.1"]);
    let impatient = Net::new(Parts { authorities: vec![certificate.pem()], patience: Duration::from_millis(200), ..Parts::default() }).unwrap();
    world.stand_in = RelayStandIn::start(&certificate).await;
    world.settings.port = world.stand_in.address.port();
    world.relay = Relay::new(world.settings.clone(), impatient.clone()).unwrap();
    world.stand_in.fail(Fault::Silence);
    assert_eq!(world.failure().await, "greeting ETIMEDOUT");
    world.stand_in.fail(Fault::MessageSilence);
    assert_eq!(world.failure().await, "message ETIMEDOUT");
    // It has the mail all the same.
    assert_eq!(world.stand_in.mails().len(), 1);

    world.settings.port = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
    world.relay = Relay::new(world.settings.clone(), impatient).unwrap();
    assert_eq!(world.failure().await, "connect ECONNREFUSED");
}
