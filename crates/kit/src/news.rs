//! What an area tells the others: that something happened, without knowing who does what about it.

use std::any::{Any, TypeId};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};

/// The deletion of an account began: from now on it is for everybody as if it were not there. Whoever does something for
/// it ends that. It is here because every area hears it.
#[derive(Clone, Debug)]
pub struct Deleting {
    pub account: Arc<str>,
}

/// An account is deleted, with all that was stored of it. Whoever still has something of it in memory forgets that.
#[derive(Clone, Debug)]
pub struct Deleted {
    pub account: Arc<str>,
}

/// An account was suspended: until that is taken back it is for everybody as if it were not there. An operator does it with
/// a command, so this is told a few seconds later.
#[derive(Clone, Debug)]
pub struct Suspended {
    pub account: Arc<str>,
}

type Hears = Arc<dyn Fn(&(dyn Any + Send + Sync)) + Send + Sync>;

/// Tells what waited.
type Early = Box<dyn FnOnce(&News) + Send>;

/// Each piece of news is a type of the area that tells it, such as `Arrived { account }`. Whoever has to do something
/// then hears it: an area above, or the program that puts the areas together, for one that does not know the teller.
#[derive(Default)]
pub(crate) struct News {
    hears: RwLock<HashMap<TypeId, Vec<Hears>>>,
    /// While those who hear are still made: what was told meanwhile.
    early: Mutex<Option<Vec<Early>>>,
}

impl News {
    pub fn on<N: Any + Send + Sync>(&self, hears: impl Fn(&N) + Send + Sync + 'static) {
        let hears: Hears = Arc::new(move |news| news.downcast_ref().into_iter().for_each(&hears));
        self.hears.write().unwrap_or_else(PoisonError::into_inner).entry(TypeId::of::<N>()).or_default().push(hears);
    }

    /// Makes those who hear. What is told until all of them are there waits for that, and is told in its order then.
    pub fn makes<T>(&self, make: impl FnOnce() -> T) -> T {
        *self.early() = Some(Vec::new());
        let made = make();
        loop {
            let mut early = self.early();
            let told = early.take().unwrap_or_default();
            if told.is_empty() {
                return made;
            }
            *early = Some(Vec::new());
            drop(early);
            told.into_iter().for_each(|tell| tell(self));
        }
    }

    pub fn tell<N: Any + Clone + Send + Sync>(&self, news: &N) {
        if let Some(early) = &mut *self.early() {
            let news = news.clone();
            return early.push(Box::new(move |to| to.tell_now(&news)));
        }
        self.tell_now(news);
    }

    fn early(&self) -> MutexGuard<'_, Option<Vec<Early>>> {
        self.early.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn tell_now<N: Any + Send + Sync>(&self, news: &N) {
        // Whoever hears it may tell something itself.
        let hears = self.hears.read().unwrap_or_else(PoisonError::into_inner).get(&TypeId::of::<N>()).cloned();
        for hears in hears.into_iter().flatten() {
            hears(news);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    #[derive(Clone)]
    struct Left(&'static str);
    #[derive(Clone)]
    struct Came(&'static str);

    #[test]
    fn is_heard_by_all_who_asked_for_it_in_their_order() {
        let (news, heard) = (Arc::new(News::default()), Arc::new(Mutex::new(Vec::new())));
        let hears = |by: &'static str| {
            let heard = Arc::clone(&heard);
            move |who: &str| heard.lock().unwrap().push(format!("{by}: {who}"))
        };
        let (first, second, third) = (hears("first"), hears("second"), hears("third"));
        let tells = Arc::clone(&news);
        news.on(move |Left(who): &Left| {
            first(who);
            tells.tell(&Came("somebody else"));
        });
        news.on(move |Left(who): &Left| second(who));
        news.on(move |Came(who): &Came| third(who));
        news.tell(&Left("anna"));
        news.tell(&"what nobody hears");
        assert_eq!(*heard.lock().unwrap(), ["first: anna", "third: somebody else", "second: anna"]);
    }
    #[test]
    fn what_is_told_while_those_who_hear_are_made_reaches_all_of_them() {
        let (news, heard) = (Arc::new(News::default()), Arc::new(Mutex::new(Vec::new())));
        let made = news.makes(|| {
            news.tell(&Left("anna"));
            for by in ["first", "second"] {
                let (heard, tells) = (Arc::clone(&heard), Arc::clone(&news));
                news.on(move |Left(who): &Left| {
                    heard.lock().unwrap().push(format!("{by}: {who}"));
                    if *who == "anna" {
                        tells.tell(&Left("whoever came with her"));
                    }
                });
            }
            news.tell(&Left("ben"));
            assert!(heard.lock().unwrap().is_empty());
            "all"
        });
        assert_eq!(made, "all");
        let with = "whoever came with her";
        let told = [("first", "anna"), ("second", "anna"), ("first", "ben"), ("second", "ben"), ("first", with), ("second", with), ("first", with), ("second", with)];
        assert_eq!(*heard.lock().unwrap(), told.map(|(by, who)| format!("{by}: {who}")));
        news.tell(&Left("carl"));
        assert_eq!(heard.lock().unwrap().len(), 10);
    }
}
