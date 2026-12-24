//! How many statements a workspace runs at once.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::oneshot;
use tokio::time::timeout;

/// Whose turn it is. Visitors share few of the turns, and wait in a line of their own: a stranger with a link could keep all
/// of them busy, and the owner's board would wait.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Lane {
    Owner,
    Visitors,
}

const RUNNING: usize = 4;
const VISITORS_RUNNING: usize = 2;
/// How many wait in a line, and how long.
const WAITING: usize = 16;
const WAIT: Duration = Duration::from_secs(2);

/// The turns of all workspaces, by their accounts. Clones are the same ones.
#[derive(Clone, Default)]
pub(super) struct Turns(Arc<Mutex<HashMap<Arc<str>, Workspace>>>);

/// One where nothing runs and nobody waits is not kept.
#[derive(Default)]
struct Workspace {
    owner: Line,
    visitors: Line,
}

#[derive(Default)]
struct Line {
    running: usize,
    waiting: VecDeque<oneshot::Sender<Turn>>,
}

/// It is over when this is dropped.
pub(super) struct Turn {
    turns: Turns,
    account: Arc<str>,
    lane: Lane,
}

impl Turns {
    /// A turn at the account's workspace, after a short wait if need be; `None` when it has too much to do.
    pub async fn take(&self, account: &Arc<str>, lane: Lane) -> Option<Turn> {
        let turn = {
            let mut all = self.all();
            let workspace = all.entry(Arc::clone(account)).or_default();
            let line = workspace.line(lane);
            // Whoever gave up waiting is still in the line.
            line.waiting.retain(|waiting| !waiting.is_closed());
            if line.waiting.len() >= WAITING {
                return None;
            }
            let (gives, turn) = oneshot::channel();
            line.waiting.push_back(gives);
            turn
        };
        self.hand_out(account);
        timeout(WAIT, turn).await.ok()?.ok()
    }

    /// Gives the turns that are free to those who wait.
    fn hand_out(&self, account: &Arc<str>) {
        // One that nobody takes any more is dropped here, and so is free again.
        while let Some((lane, waiting)) = self.next(account) {
            let _ = waiting.send(Turn { turns: self.clone(), account: Arc::clone(account), lane });
        }
    }

    /// Who has the next free turn. The owner goes first.
    fn next(&self, account: &Arc<str>) -> Option<(Lane, oneshot::Sender<Turn>)> {
        let mut all = self.all();
        let workspace = all.get_mut(account)?;
        for lane in [Lane::Owner, Lane::Visitors] {
            if workspace.has_room(lane)
                && let Some(waiting) = workspace.line(lane).waiting.pop_front()
            {
                workspace.line(lane).running += 1;
                return Some((lane, waiting));
            }
        }
        if [&workspace.owner, &workspace.visitors].iter().all(|line| line.running == 0 && line.waiting.is_empty()) {
            all.remove(account);
        }
        None
    }

    fn all(&self) -> MutexGuard<'_, HashMap<Arc<str>, Workspace>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Workspace {
    fn line(&mut self, lane: Lane) -> &mut Line {
        match lane {
            Lane::Owner => &mut self.owner,
            Lane::Visitors => &mut self.visitors,
        }
    }

    fn has_room(&self, lane: Lane) -> bool {
        self.owner.running + self.visitors.running < RUNNING && (lane == Lane::Owner || self.visitors.running < VISITORS_RUNNING)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        if let Some(workspace) = self.turns.all().get_mut(&self.account) {
            workspace.line(self.lane).running -= 1;
        }
        self.turns.hand_out(&self.account);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::task::JoinHandle;
    use tokio::time::{Instant, sleep};

    /// Somebody who wants a turn, and has got into the line.
    async fn waits(turns: &Turns, lane: Lane) -> JoinHandle<Option<Turn>> {
        let (turns, account) = (turns.clone(), "anna".into());
        let waits = tokio::spawn(async move { turns.take(&account, lane).await });
        sleep(Duration::from_millis(1)).await;
        waits
    }

    async fn takes(turns: &Turns, lane: Lane) -> Turn {
        turns.take(&"anna".into(), lane).await.unwrap()
    }

    #[tokio::test(start_paused = true)]
    async fn visitors_leave_half_of_the_turns_to_the_owner() {
        let turns = Turns::default();
        let _visitors = (takes(&turns, Lane::Visitors).await, takes(&turns, Lane::Visitors).await);
        let begun = Instant::now();
        assert!(turns.take(&"anna".into(), Lane::Visitors).await.is_none());
        assert_eq!(begun.elapsed(), WAIT);
        let _owner = (takes(&turns, Lane::Owner).await, takes(&turns, Lane::Owner).await);
        assert!(turns.take(&"anna".into(), Lane::Owner).await.is_none());
        assert!(turns.take(&"ben".into(), Lane::Visitors).await.is_some(), "another workspace has turns of its own");
    }

    #[tokio::test(start_paused = true)]
    async fn the_owner_goes_first_when_a_turn_is_free() {
        let turns = Turns::default();
        let visitor = takes(&turns, Lane::Visitors).await;
        let own = [takes(&turns, Lane::Owner).await, takes(&turns, Lane::Owner).await, takes(&turns, Lane::Owner).await];
        let (second_visitor, owner) = (waits(&turns, Lane::Visitors).await, waits(&turns, Lane::Owner).await);
        drop(visitor);
        let owner = owner.await.unwrap().unwrap();
        assert!(!second_visitor.is_finished());
        drop(owner);
        assert!(second_visitor.await.unwrap().is_some());
        drop(own);
        assert!(turns.all().is_empty(), "nothing is kept of a workspace that has nothing to do");
    }

    #[tokio::test(start_paused = true)]
    async fn sixteen_wait_and_whoever_goes_leaves_their_place() {
        let turns = Turns::default();
        let running = [takes(&turns, Lane::Visitors).await, takes(&turns, Lane::Visitors).await];
        let mut line = Vec::new();
        for _ in 0..WAITING {
            line.push(waits(&turns, Lane::Visitors).await);
        }
        let begun = Instant::now();
        assert!(turns.take(&"anna".into(), Lane::Visitors).await.is_none());
        assert_eq!(begun.elapsed(), Duration::ZERO, "the line is full");
        // The first two leave: one while it waits, and one at the moment in which it gets a turn.
        let (first, second) = (line.remove(0), line.remove(0));
        first.abort();
        assert!(first.await.is_err());
        let last = waits(&turns, Lane::Visitors).await;
        second.abort();
        drop(running);
        assert!(line.remove(0).await.unwrap().is_some() && line.remove(0).await.unwrap().is_some());
        for waiting in line {
            assert!(waiting.await.unwrap().is_some());
        }
        assert!(last.await.unwrap().is_some());
        assert!(turns.all().is_empty());
    }
}
