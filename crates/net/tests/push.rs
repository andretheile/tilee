//! Notifications to a stand-in push service, which has a real one's name: what it gets, what the device reads,
//! and what each answer means.

use std::fs;
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt as _;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tempfile::TempDir;
use tilee_net::{Lookup, Net, Notice, Parts, Pushed, Pushes, Reach, Subscription};
use tilee_stand_ins::{Certificate, Device, PushStandIn, good_until};

const ORIGIN: &str = "https://board.example.org";
const NOTICE: Notice<'static> = Notice { title: "Plan", body: "Leave at 8", opens: "https://board.example.org/", badge: 2, language: "en", topic: "abcDEF_-123" };

struct World {
    service: PushStandIn,
    pushes: Pushes,
    folder: TempDir,
}

async fn world() -> World {
    let certificate = PushStandIn::certificate();
    let service = PushStandIn::start(&certificate).await;
    let folder = tempfile::tempdir().unwrap();
    let pushes = Pushes::open(folder.path(), ORIGIN, leading_to(service.address(), &certificate, Reach::only(|_| true))).unwrap();
    World { service, pushes, folder }
}

fn leading_to(address: SocketAddr, certificate: &Certificate, reach: Reach) -> Net {
    let lookup = Lookup::new(move |_, _| async move { Ok(vec![address]) });
    Net::new(Parts { reach, lookup, authorities: vec![certificate.pem()], patience: Duration::from_secs(5), ..Parts::default() }).unwrap()
}

fn subscribed(device: &Device) -> Subscription {
    let [endpoint, key, secret] = device.subscription();
    Subscription::parse(&endpoint, &key, &secret).unwrap()
}

#[tokio::test]
async fn a_notification_is_read_by_its_device_and_by_nobody_else() {
    let world = world().await;
    let (phone, laptop) = (Device::new("phone"), Device::new("laptop"));
    assert_eq!(world.pushes.send(&subscribed(&phone), &NOTICE, SystemTime::now()).await, Pushed::Taken);
    assert_eq!(world.pushes.send(&subscribed(&phone), &NOTICE, SystemTime::now()).await, Pushed::Taken);

    let [one, two] = &world.service.taken_for(&phone, ORIGIN)[..] else { panic!("two messages") };
    let read = phone.read(&one.body).unwrap();
    assert!(read.contains(r#""title":"Plan""#) && read.contains(r#""body":"Leave at 8""#) && read.contains(r#""app_badge":"2""#), "{read}");
    assert_eq!(laptop.read(&one.body), None);
    assert_ne!(one.body, two.body);
    for (name, value) in [("ttl", "86400"), ("urgency", "normal"), ("topic", "abcDEF_-123"), ("content-encoding", "aes128gcm"), ("content-type", "application/octet-stream")] {
        assert_eq!(one.header(name), Some(value));
    }
    // A push service takes one for a day at most.
    let left = good_until(one) - SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    assert!((60 * 60..=24 * 60 * 60).contains(&left), "{left}");
    // The same token within the hour, as Apple asks for.
    assert_eq!(one.header("authorization"), two.header("authorization"));
    assert!(one.header("authorization").unwrap().ends_with(&format!(", k={}", world.pushes.public_key())));
}

#[tokio::test]
async fn each_answer_says_what_to_do_next() {
    let world = world().await;
    let device = Device::new("phone");
    let said = |status: u16| format!("its push service answered {status}");
    let later = |seconds: Option<u64>, status| Pushed::Later { after: seconds.map(Duration::from_secs), why: said(status) };
    for (status, retry_after, expected) in [
        (200, None, Pushed::Taken),
        (404, None, Pushed::Gone),
        (410, None, Pushed::Gone),
        (429, Some(7), later(Some(7), 429)),
        (429, None, later(Some(60), 429)),
        (500, None, later(None, 500)),
        (503, Some(9), later(None, 503)),
        (400, None, Pushed::Refused { why: said(400) }),
        (302, None, Pushed::Refused { why: said(302) }),
    ] {
        world.service.answer(&device, status, retry_after);
        assert_eq!(world.pushes.send(&subscribed(&device), &NOTICE, SystemTime::now()).await, expected);
    }
}

#[tokio::test]
async fn a_push_service_that_is_not_there_or_inside_gets_nothing() {
    let World { service, folder, .. } = world().await;
    let certificate = PushStandIn::certificate();
    let device = subscribed(&Device::new("phone"));
    let through = async |net| Pushes::open(folder.path(), ORIGIN, net).unwrap().send(&device, &NOTICE, SystemTime::now()).await;
    assert_eq!(through(leading_to(service.address(), &certificate, Reach::public())).await, Pushed::Refused { why: "not_public".into() });
    // This one's certificate is none that is trusted.
    assert_eq!(through(leading_to(service.address(), &certificate, Reach::only(|_| true))).await, Pushed::Later { after: None, why: "tls".into() });
    let nobody = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    assert_eq!(through(leading_to(nobody, &certificate, Reach::only(|_| true))).await, Pushed::Later { after: None, why: "connect".into() });
    assert_eq!(service.count(), 0);
}

#[test]
fn the_key_is_made_once_and_for_the_hub_alone() {
    let folder = tempfile::tempdir().unwrap();
    let data = folder.path().join("data");
    let open = || Pushes::open(&data, ORIGIN, Net::new(Parts::default()).unwrap());
    let key = open().unwrap().public_key().to_owned();
    assert_eq!(open().unwrap().public_key(), key);
    let file = data.join("vapid-key.pem");
    assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(fs::read_dir(&data).unwrap().count(), 1);

    fs::write(&file, "garbage").unwrap();
    assert!(open().err().unwrap().to_string().contains("is damaged: restore it from a backup"));
    fs::remove_file(&file).unwrap();
    fs::create_dir(&file).unwrap();
    assert!(open().err().unwrap().to_string().contains("must be a regular file"));
}

/// A key as the hub's file had it before the hub was written in Rust. With it nobody has to allow notifications
/// again. TEST VALUES ONLY, made for this test.
#[test]
fn a_key_that_was_there_before_stays_the_same() {
    const KEY: &str = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgxOK6Me9w3ec6IIyypjhtzHz/hYdDcqgFyKiLo77nFB6hRANCAASXY/ah6xO8Jo6pSqmIo/l4OnkpeiP2xwlNye0fhcjrIn5kEh0wn/0JAqKACRJjfvGNnybj+Yo0AtBz5aSMkDsO";
    const PUBLIC: &str = "BJdj9qHrE7wmjqlKqYij-Xg6eSl6I_bHCU3J7R-FyOsifmQSHTCf_QkCooAJEmN-8Y2fJuP5ijQC0HPlpIyQOw4";
    let folder = tempfile::tempdir().unwrap();
    let kind = "PRIVATE KEY";
    let (first, rest) = KEY.split_at(64);
    let (second, third) = rest.split_at(64);
    fs::write(folder.path().join("vapid-key.pem"), format!("-----BEGIN {kind}-----\n{first}\n{second}\n{third}\n-----END {kind}-----\n")).unwrap();
    let pushes = Pushes::open(folder.path(), ORIGIN, Net::new(Parts::default()).unwrap()).unwrap();
    assert_eq!(pushes.public_key(), PUBLIC);
}
