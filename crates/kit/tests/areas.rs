//! Areas that are made one after the other, of which each counts on the others.

use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use tilee_kit::settings::Env;
use tilee_kit::{Clock, Kit, Log, Tuning};

/// News of the first area.
#[derive(Clone)]
struct Found(&'static str);

#[tokio::test(flavor = "multi_thread")]
async fn what_an_area_does_when_it_is_made_counts_on_those_that_are_made_later() {
    let folder = tempfile::tempdir().unwrap();
    let env: Env = [("DATA_DIR", folder.path().to_str().unwrap())].into_iter().collect();
    let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
    let (heard, helper) = (Arc::new(Mutex::new(Vec::new())), Arc::new(OnceLock::new()));
    let (step, round) = kit.makes(|| {
        let (tells, asks, to) = (Arc::clone(&kit), Arc::clone(&helper), Arc::clone(&heard));
        let step = kit.change_all(move |everyone| {
            everyone.after(move || tells.tell(&Found("in a step")));
            Ok(())
        });
        let round = kit.work.every("looks", Duration::from_secs(60), move || {
            to.lock().unwrap().push(asks.get().copied().unwrap_or("nobody helps"));
            async { Ok(()) }
        });
        round.soon();
        // There is time for both to be done.
        std::thread::sleep(Duration::from_millis(50));
        let hears = Arc::clone(&heard);
        kit.on(move |Found(what): &Found| hears.lock().unwrap().push(what));
        helper.set("in a round").unwrap();
        (step, round)
    });
    step.await.unwrap();
    round.now().await;
    kit.tell(&Found("later"));
    let heard = heard.lock().unwrap();
    assert_eq!((heard[0], *heard.last().unwrap()), ("in a step", "later"));
    assert!(heard.contains(&"in a round") && !heard.contains(&"nobody helps"), "{heard:?}");
}
