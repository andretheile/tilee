//! The documents at the apps' own addresses, in which they say who they are.
//!
//! One is read while somebody who is signed in looks at what an app asks, and never otherwise. So that nobody can keep all of
//! that busy with addresses that answer slowly, a person has one read at a time, and a few are read at once on the whole
//! server; more of them wait, but no longer than reading one may take.

use std::collections::HashMap;
use std::future::ready;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::FutureExt as _;
use futures_util::future::{BoxFuture, Shared, WeakShared};
use tilee_kit::limits::Opened;
use tilee_net::{File, Net, Url};
use tokio::sync::Semaphore;
use tokio::time::timeout;

use crate::app::{Document, read_document};

const ASKED: File =
    File { client: "Tilee-client-metadata/1", accept: "application/json", stays: "the app's metadata document is", within: Duration::from_secs(5), most: 16 * 1024 };
const AT_ONCE: usize = 4;
const WAITING: usize = 8;

/// What was read, or why there is nothing to go by.
type Read = Result<Document, Arc<str>>;

pub(crate) struct Documents(Arc<Reading>);

struct Reading {
    net: Net,
    places: Semaphore,
    waiting: Semaphore,
    /// Each address that is being read, for whoever else asks for it.
    going: Mutex<HashMap<String, WeakShared<BoxFuture<'static, Read>>>>,
    readers: Opened<Arc<str>>,
}

impl Documents {
    pub fn new(net: &Net) -> Self {
        let (places, waiting) = (Semaphore::new(AT_ONCE), Semaphore::new(WAITING));
        Self(Arc::new(Reading { net: net.clone(), places, waiting, going: Mutex::default(), readers: Opened::default() }))
    }

    /// Reads the document at this address for a person.
    pub async fn read(&self, at: &str, person: &Arc<str>) -> Read {
        self.begin(at, person).await
    }

    fn begin(&self, at: &str, person: &Arc<str>) -> Shared<BoxFuture<'static, Read>> {
        let mut going = self.0.going.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(reading) = going.get(at).and_then(WeakShared::upgrade) {
            return reading;
        }
        going.retain(|_, reading| reading.upgrade().is_some());
        let Some(reads) = self.0.readers.open(Arc::clone(person), 1) else {
            return ready(Err("another app of yours is being looked up right now; try again in a moment".into())).boxed().shared();
        };
        let (this, address) = (Arc::clone(&self.0), at.to_owned());
        let reading = async move {
            let _reads = reads;
            this.read(&address).await
        };
        let reading = reading.boxed().shared();
        // There is one until it is over, or nobody waits for it any more.
        going.extend(reading.downgrade().map(|reading| (at.to_owned(), reading)));
        reading
    }
}

impl Reading {
    async fn read(&self, at: &str) -> Read {
        let busy = || Arc::from("other apps are being looked up right now; try again in a moment");
        let _place = match self.places.try_acquire() {
            Ok(place) => place,
            Err(_) => {
                let _waits = self.waiting.try_acquire().map_err(|_| busy())?;
                // Whatever is being read ends in that time.
                let place = timeout(ASKED.within, self.places.acquire()).await.map_err(|_| busy())?;
                place.map_err(|_| busy())?
            }
        };
        let url = Url::parse(at).map_err(|_| "it is no address")?;
        let bytes = self.net.file(&url, &ASKED).await.map_err(|failure| failure.to_string())?;
        Ok(read_document(at, &bytes)?)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use tilee_net::{Lookup, Parts};
    use tokio::time::sleep;

    use super::*;

    /// Documents whose hosts are looked up for three seconds, and then not found. With how often one was looked up.
    fn slow() -> (Documents, Arc<AtomicUsize>) {
        let asked = Arc::new(AtomicUsize::new(0));
        let counts = Arc::clone(&asked);
        let lookup = Lookup::new(move |_, _| {
            counts.fetch_add(1, Ordering::Relaxed);
            async {
                sleep(Duration::from_secs(3)).await;
                Err(std::io::Error::other("no such host"))
            }
        });
        (Documents::new(&Net::new(Parts { lookup, ..Parts::default() }).unwrap()), asked)
    }

    fn why(read: Read) -> String {
        read.unwrap_err().to_string()
    }

    const NOT_FOUND: &str = "app.example could not be looked up";
    const BUSY: &str = "other apps are being looked up right now; try again in a moment";
    const YOURS: &str = "another app of yours is being looked up right now; try again in a moment";

    #[tokio::test(start_paused = true)]
    async fn one_address_is_read_once_for_all_who_ask_meanwhile() {
        let (documents, asked) = slow();
        let [ann, bob] = ["ann", "bob"].map(Arc::from);
        let read = |path: &str, person| {
            let at = format!("https://app.example/{path}");
            let documents = &documents;
            async move { why(documents.read(&at, person).await) }
        };
        let answers = tokio::join!(read("a", &ann), read("a", &bob), read("a", &ann), read("b", &ann));
        assert_eq!(answers, (NOT_FOUND.into(), NOT_FOUND.into(), NOT_FOUND.into(), YOURS.into()));
        assert_eq!(asked.load(Ordering::Relaxed), 1);
        // Afterwards it is read anew.
        assert_eq!((read("a", &ann).await, asked.load(Ordering::Relaxed)), (NOT_FOUND.into(), 2));
    }

    #[tokio::test(start_paused = true)]
    async fn whoever_goes_away_leaves_their_place() {
        let (documents, _) = slow();
        let ann = Arc::from("ann");
        assert!(timeout(Duration::from_secs(1), documents.read("https://app.example/a", &ann)).await.is_err());
        assert_eq!(why(documents.read("https://app.example/b", &ann).await), NOT_FOUND);
        assert_eq!(documents.0.places.available_permits(), AT_ONCE);
    }

    #[tokio::test(start_paused = true)]
    async fn a_few_are_read_at_once_and_a_few_more_wait() {
        let (documents, asked) = slow();
        let read = |person: usize| {
            let documents = &documents;
            async move { why(documents.read(&format!("https://app.example/{person}"), &person.to_string().into()).await) }
        };
        let answers = futures_util::future::join_all((0..13).map(read)).await;
        // Four at first and four more after three seconds. For the rest there was no turn within five.
        let (found, busy) = answers.split_at(8);
        assert!(found.iter().all(|answer| answer == NOT_FOUND) && busy.iter().all(|answer| answer == BUSY));
        assert_eq!(asked.load(Ordering::Relaxed), 8);
    }
}
