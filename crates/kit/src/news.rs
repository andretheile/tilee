//! What an area tells the others: that something happened, without knowing who does what about it.

use std::any::{Any, TypeId};
use std::collections::HashMap;
use std::sync::{Arc, PoisonError, RwLock};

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

/// An account was suspended: until that is taken back it is for everybody as if it were not there.
#[derive(Clone, Debug)]
pub struct Suspended {
    pub account: Arc<str>,
}

type Hears = Arc<dyn Fn(&(dyn Any + Send + Sync)) + Send + Sync>;

/// Each piece of news is a type of the area that tells it, such as `NewPassword { account }`. Whoever has to do something
/// then hears it: an area above, or the program that puts the areas together, for one that does not know the teller.
#[derive(Default)]
pub(crate) struct News(RwLock<HashMap<TypeId, Vec<Hears>>>);

impl News {
    pub fn on<N: Any + Send + Sync>(&self, hears: impl Fn(&N) + Send + Sync + 'static) {
        let hears: Hears = Arc::new(move |news| news.downcast_ref().into_iter().for_each(&hears));
        self.0.write().unwrap_or_else(PoisonError::into_inner).entry(TypeId::of::<N>()).or_default().push(hears);
    }

    pub fn tell<N: Any + Send + Sync>(&self, news: &N) {
        // Whoever hears it may tell something itself.
        let hears = self.0.read().unwrap_or_else(PoisonError::into_inner).get(&TypeId::of::<N>()).cloned();
        for hears in hears.into_iter().flatten() {
            hears(news);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    struct Left(&'static str);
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
}
