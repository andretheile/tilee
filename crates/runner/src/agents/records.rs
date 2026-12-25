//! What the agents have written down of conversations that nobody goes on with.
//!
//! Each CLI keeps what was said in a session in its own home, and most never remove any of it. What a conversation still
//! goes on in stays, however old it is.

use tilee_rules::agents::Agent;
use tilee_workspace::request::Failure;
use tilee_workspace::tidy::{Sweep, Swept};

use super::Agents;
use super::cli::{Records, of};
use crate::tidy::{OLD, sweep};
use crate::users::User;

impl Agents {
    /// The conversations that an agent could go on with.
    pub fn conversations(&self) -> Vec<String> {
        self.sessions().conversations()
    }

    /// Removes what an agent has written down of the conversations that are over, and what is old and of none that goes on.
    /// None of its runs may go.
    pub async fn remove_records(&self, agent: Agent, over: &[String]) -> Result<Swept, Failure> {
        let Records { of_sessions, removes_old_ones, of_starts } = of(agent).records;
        if of_sessions.is_empty() && of_starts.is_empty() {
            return Ok(Swept::default());
        }
        let (gone, keep) = {
            let sessions = self.sessions();
            let gone: Vec<_> = over.iter().filter_map(|conversation| sessions.of(conversation, agent)).map(str::to_owned).collect();
            let keep = sessions.with(agent).into_iter().filter(|session| !gone.contains(session)).collect();
            (gone, keep)
        };
        let user = User::Agent(agent);
        let home = self.0.users.home(user, &self.0.home).display().to_string();
        let paths = |paths: &[&str]| paths.iter().map(|&path| path.to_owned()).collect();
        let sweeps = vec![
            Sweep { folder: home.clone(), paths: paths(of_sessions), unwritten_for: (!removes_old_ones).then_some(OLD.as_secs()), keep, gone },
            Sweep { folder: home, paths: paths(of_starts), unwritten_for: Some(OLD.as_secs()), ..Sweep::default() },
        ];
        sweep(&self.0.users, user, sweeps).await
    }

    /// Nobody asks for these conversations again.
    pub fn are_over(&self, conversations: &[String]) {
        self.sessions().drop_all(conversations);
    }
}
