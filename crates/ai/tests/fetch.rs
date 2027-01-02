//! A file comes whole and right, or not at all.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use tilee_ai::fetch::{AWAITED, NotFetched, Source, beside, fetch};
use tilee_net::{Lookup, Net, Parts};
use tilee_stand_ins::{Asked, Certificate, Reply, Web};

const FILE: &[u8] = b"a model with many numbers in it";

/// A server for `files.test` that answers each request with what `says` gives for how many there were before.
async fn server(says: impl Fn(usize, &Asked) -> Reply + Send + Sync + 'static) -> (Web, Net) {
    let certificate = Certificate::of(&["files.test", "elsewhere.test"]);
    let count = Arc::new(AtomicUsize::new(0));
    let web = Web::start(Some(&certificate), move |asked| std::future::ready(says(count.fetch_add(1, Ordering::SeqCst), &asked))).await;
    let out = "93.184.215.14:443".parse().unwrap();
    let lookup = Lookup::new(move |_, _| async move { Ok(vec![out]) });
    let net = Net::new(Parts { lookup, stands: [(out, web.address)].into(), authorities: vec![certificate.pem()], ..Parts::default() }).unwrap();
    (web, net)
}

fn source(sha256: &str) -> Source<'_> {
    Source { url: "https://files.test/model.gguf", size: FILE.len() as u64, sha256 }
}

/// Some bytes from `from` to `to`, as a part of the file.
fn part(from: usize, to: usize) -> Reply {
    Reply::Answer { status: 206, headers: Vec::new(), body: FILE[from..to].to_vec() }
}

#[tokio::test]
async fn it_goes_on_where_it_broke_off_and_follows_to_where_the_file_is() {
    let (web, net) = server(|before, asked| match (before, &asked.path[..]) {
        (0 | 2, "/model.gguf") => Reply::status(302).with("location", "https://elsewhere.test/there?signed=1"),
        (1, "/there?signed=1") => part(0, 10),
        (_, "/there?signed=1") => part(10, FILE.len()),
        _ => Reply::status(404),
    })
    .await;
    let folder = tempfile::tempdir().unwrap();
    let (to, mut heard) = (folder.path().join("models/model.gguf"), Vec::new());
    let sum = sum(FILE);
    fetch(&net, &source(&sum), &to, AWAITED, |has| heard.push(has)).await.unwrap();
    assert_eq!(std::fs::read(&to).unwrap(), FILE);
    assert_eq!((heard.first(), heard.last()), (Some(&10), Some(&(FILE.len() as u64))));
    let ranges: Vec<_> = web.asked().iter().map(|asked| asked.header("range").unwrap().to_owned()).collect();
    assert_eq!(ranges, ["bytes=0-", "bytes=0-", "bytes=10-", "bytes=10-"]);
    assert!(!beside(&to, ".part").exists());
    // It is there, and nobody is asked again.
    fetch(&net, &source(&sum), &to, AWAITED, |_| panic!("nothing comes")).await.unwrap();
    assert_eq!(web.asked().len(), 4);
}

#[tokio::test]
async fn what_somebody_changed_is_not_taken() {
    let (web, net) = server(|_, _| part(0, FILE.len())).await;
    let folder = tempfile::tempdir().unwrap();
    let to = folder.path().join("model.gguf");
    let failure = fetch(&net, &source(&"0".repeat(64)), &to, AWAITED, |_| ()).await;
    assert!(matches!(&failure, Err(NotFetched::Another(host)) if host == "files.test"), "{failure:?}");
    assert!(!to.exists() && !beside(&to, ".part").exists() && web.asked().len() == 2);
}

#[tokio::test]
async fn a_file_that_does_not_end_is_none() {
    let (_web, net) = server(|_, _| Reply::ok([FILE, b" and more"].concat())).await;
    let folder = tempfile::tempdir().unwrap();
    let to = folder.path().join("model.gguf");
    let failure = fetch(&net, &source(&sum(FILE)), &to, AWAITED, |_| ()).await;
    assert!(matches!(failure, Err(NotFetched::Another(_))), "{failure:?}");
    assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 0);
}

fn sum(bytes: &[u8]) -> String {
    use aws_lc_rs::digest::{SHA256, digest};
    digest(&SHA256, bytes).as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}
