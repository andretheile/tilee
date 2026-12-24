//! What is on its way: the scripts that wait to be fetched or are, and the requests that wait for them.

use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tilee_kit::Going;
use tokio::sync::Notify;

use crate::address::ScriptPath;
use crate::bounds::Whose;

/// All of them, each once however many accounts name it. It is in memory alone: when the hub ends, what was on its way
/// is missing again, and the next look at the names sends for it.
///
/// A script is added on the directory's thread when the change that sends for it is kept, and goes when what became of
/// it is stored. So whoever finds on that thread neither the script nor that it is coming knows that it is not.
#[derive(Default)]
pub struct Coming {
    all: Mutex<All>,
    /// Told when there is something to fetch.
    more: Notify,
    /// Told when a script is not coming any more, because it is there or could not be had.
    gone: Notify,
}

#[derive(Default)]
struct All {
    paths: HashSet<Arc<str>>,
    /// What waits, by account. They take turns, so that one who needs much holds up nobody.
    turns: VecDeque<(Arc<str>, VecDeque<Errand>)>,
}

/// A script to be fetched for an account. It is coming until this is dropped.
pub struct Errand {
    pub account: Arc<str>,
    pub whose: Whose,
    pub script: ScriptPath,
    coming: Arc<Coming>,
    _going: Going,
}

impl Coming {
    pub fn send(self: &Arc<Self>, account: &Arc<str>, whose: Whose, scripts: Vec<ScriptPath>, going: impl Fn() -> Going) {
        let mut all = self.all();
        let new: Vec<_> = scripts.into_iter().filter(|script| all.paths.insert(Arc::clone(script.path()))).collect();
        if new.is_empty() {
            return;
        }
        let errands = new.into_iter().map(|script| Errand { account: Arc::clone(account), whose, script, coming: Arc::clone(self), _going: going() });
        match all.turns.iter_mut().find(|(of, _)| of == account) {
            Some((_, waits)) => waits.extend(errands),
            None => all.turns.push_back((Arc::clone(account), errands.collect())),
        }
        drop(all);
        self.more.notify_waiters();
    }

    /// The next one to fetch, once there is one.
    pub async fn next(&self) -> Errand {
        loop {
            let more = self.more.notified();
            if let Some(errand) = self.all().next() {
                return errand;
            }
            more.await;
        }
    }

    pub fn has(&self, path: &str) -> bool {
        self.all().paths.contains(path)
    }

    pub fn count(&self) -> usize {
        self.all().paths.len()
    }

    /// Waits until a script is not coming any more.
    pub async fn over(&self, path: &str) {
        loop {
            let gone = self.gone.notified();
            if !self.has(path) {
                return;
            }
            gone.await;
        }
    }

    fn all(&self) -> MutexGuard<'_, All> {
        self.all.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl All {
    fn next(&mut self) -> Option<Errand> {
        let (account, mut waits) = self.turns.pop_front()?;
        let errand = waits.pop_front();
        if !waits.is_empty() {
            self.turns.push_back((account, waits));
        }
        errand
    }
}

impl Drop for Errand {
    fn drop(&mut self) {
        self.coming.all().paths.remove(&**self.script.path());
        self.coming.gone.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tilee_kit::{Log, Tuning, Work};
    use tokio::time::timeout;

    use super::*;

    fn scripts(names: &[&str]) -> Vec<ScriptPath> {
        names.iter().map(|name| ScriptPath::read(&format!("/npm/{name}@1.0.0")).unwrap()).collect()
    }

    #[tokio::test]
    async fn accounts_take_turns_and_a_script_comes_once() {
        let (coming, work) = (Arc::new(Coming::default()), Work::new(Tuning::default(), Log::to_stdout()));
        coming.send(&"anna".into(), Whose::Own, scripts(&["a", "b", "c"]), || work.going());
        coming.send(&"ben".into(), Whose::Own, scripts(&["b", "d"]), || work.going());
        coming.send(&"eve".into(), Whose::Own, scripts(&["a"]), || work.going());
        coming.send(&"anna".into(), Whose::Shown, scripts(&["e"]), || work.going());
        assert_eq!(coming.count(), 5);
        let mut fetched = Vec::new();
        for _ in 0..5 {
            let errand = coming.next().await;
            fetched.push(format!("{} {}", errand.account, &errand.script.path()[5..6]));
        }
        assert_eq!(fetched, ["anna a", "ben d", "anna b", "anna c", "anna e"]);
        assert_eq!(coming.count(), 0);
        timeout(Duration::from_secs(1), work.settled()).await.unwrap();
    }

    #[tokio::test]
    async fn whoever_waits_for_a_script_hears_when_it_is_over() {
        let (coming, work) = (Arc::new(Coming::default()), Work::new(Tuning::default(), Log::to_stdout()));
        coming.over("/npm/a@1.0.0").await;
        let next = tokio::spawn({
            let coming = Arc::clone(&coming);
            async move { coming.next().await }
        });
        tokio::task::yield_now().await;
        coming.send(&"anna".into(), Whose::Own, scripts(&["a"]), || work.going());
        let errand = next.await.unwrap();
        let waits = tokio::spawn({
            let coming = Arc::clone(&coming);
            async move { coming.over("/npm/a@1.0.0").await }
        });
        tokio::task::yield_now().await;
        assert!(coming.has("/npm/a@1.0.0") && !waits.is_finished());
        drop(errand);
        timeout(Duration::from_secs(1), waits).await.unwrap().unwrap();
    }
}
