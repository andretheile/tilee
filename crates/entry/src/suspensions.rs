//! An operator suspends an account with a command, which is a process of its own. So the hub looks every few seconds who
//! was suspended meanwhile, by whomever, and tells its areas. Nobody else tells them.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tilee_kit::{Answer, Kit, Suspended, Time};

use crate::entry::Entry;

/// The round that looks for them.
const ROUND: &str = "suspensions";
const LOOKS: Duration = Duration::from_secs(5);

struct Suspensions {
    kit: Arc<Kit>,
    newest: Mutex<Newest>,
}

/// The newest suspensions that were told of.
struct Newest {
    at: Time,
    /// All of that moment, as another one can still come.
    accounts: Vec<Arc<str>>,
}

/// Those from before now are known to nobody here, as nothing was done for these accounts yet.
pub(crate) fn begin(entry: &Entry) {
    let kit = &entry.kit;
    let newest = Newest { at: kit.clock.now(), accounts: Vec::new() };
    let suspensions = Arc::new(Suspensions { kit: Arc::clone(kit), newest: Mutex::new(newest) });
    kit.work.every(ROUND, LOOKS, move || Arc::clone(&suspensions).look());
}

impl Suspensions {
    fn newest(&self) -> MutexGuard<'_, Newest> {
        self.newest.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn look(self: Arc<Self>) -> Answer<()> {
        let since = self.newest().at;
        let suspended = self.kit.look_at_all(move |everyone| Ok(everyone.suspended_since(since)?)).await?;
        let Some(&(_, at)) = suspended.last() else { return Ok(()) };
        let accounts = suspended.iter().filter(|(_, when)| *when == at).map(|(account, _)| Arc::clone(account)).collect();
        let before = std::mem::replace(&mut *self.newest(), Newest { at, accounts });
        for (account, when) in suspended {
            if when > before.at || !before.accounts.contains(&account) {
                self.kit.tell(&Suspended { account });
            }
        }
        Ok(())
    }
}
