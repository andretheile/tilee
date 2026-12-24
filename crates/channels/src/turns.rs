//! One thing at a time for each account.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, PoisonError};

#[derive(Clone, Default)]
pub struct Turns(Arc<Mutex<HashSet<Arc<str>>>>);

/// It is an account's turn until this goes.
pub struct Turn {
    of: Turns,
    account: Arc<str>,
}

impl Turns {
    /// `None` while something of this account is still being done.
    pub fn take(&self, account: &Arc<str>) -> Option<Turn> {
        let is_free = self.0.lock().unwrap_or_else(PoisonError::into_inner).insert(Arc::clone(account));
        is_free.then(|| Turn { of: self.clone(), account: Arc::clone(account) })
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.of.0.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.account);
    }
}
