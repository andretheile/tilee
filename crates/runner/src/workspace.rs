//! A workspace's runner: its parts, put together, for as long as the workspace runs.

use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use tilee_log::Log;
use tilee_net::{Net, Parts};
use tilee_rules::abilities::{Abilities, Ability};
use tokio::task::JoinSet;

use crate::board::Board;
use crate::hub::{Came, Hub};
use crate::repo::{Held, Repository};
use crate::reports::{Kind, Reporter, Reports};
use crate::secrets::Secrets;
use crate::settings::Settings;
use crate::triggers::{Kinds, Triggers};
use crate::users::Users;

const TRIGGERS: &str = "/api/workspace/triggers";
const SECRETS: &str = ".board/secrets.json";

/// What of it is still to be done when it is told to stop may take so long: the container is killed soon after.
const ENDING: Duration = Duration::from_secs(5);

/// Prepares the workspace, and then does what the hub asks for until `stop`. It ends by itself only when it cannot go on.
pub async fn run(settings: &Settings, users: Users, log: &Log, stop: impl Future<Output = ()>) -> Result<(), Box<dyn std::error::Error>> {
    let mut stop = pin!(stop);
    let hub = Hub::new(Net::new(Parts::default())?, settings.hub.clone(), &settings.token)?;
    let repository = Arc::new(Repository::new(users.clone(), settings.repository.clone(), &settings.home, log.clone()));
    let prepared = async {
        let held = Held::on(&hub, log).await;
        let taken = repository.prepare(&settings.template, &settings.hub, held.as_ref()).await;
        taken.map(|taken| (held, taken))
    };
    let (held, taken) = tokio::select! {
        prepared = prepared => prepared?,
        () = &mut stop => return Ok(()),
    };

    let reports = Reports::new(log.clone());
    let secrets = Secrets::open(settings.home.join(SECRETS), users.are_apart(), reports.clone(), log.clone())?;
    let board = Board::new(repository, secrets.clone(), reports.clone(), hub.clone(), held, taken, log.clone());

    let mut reporter = Reporter::new(reports.clone(), hub.clone());
    board.report(&mut reporter);
    reporter.add(Kind::Secrets, secrets.report());

    let mut kinds = Kinds::default();
    secrets.answer(&mut kinds);
    reporter.answer(&mut kinds);
    board.answer(&mut kinds);

    // Nothing goes up before the hub has the workspace on its line.
    let watch = board.clone().watch().await;
    let all = reporter.kinds();
    let mut triggers = Triggers::new(kinds, hub.clone(), log.clone());
    let mut line = hub.line(TRIGGERS, &Abilities::from_iter([Ability::Scripts]), log.clone());
    log.info("runner.start", &[("dir", &settings.repository.display()), ("hub", &settings.hub)]);
    // What it sends of a board is much to put together, and nothing else is to wait for it.
    let mut beside = JoinSet::new();
    beside.spawn(reporter.send());
    beside.spawn(watch);
    beside.spawn(board.clone().keep_edits());
    loop {
        tokio::select! {
            came = line.next() => match came {
                Came::Connected => reports.anew(all.iter().copied()),
                Came::Asked(trigger) => triggers.take(trigger),
            },
            Some(Err(failed)) = beside.join_next() => return Err(failed.into()),
            () = &mut stop => break,
        }
    }
    // Whatever changes the repository now is through then, and nothing changes it any more.
    let _last = tokio::time::timeout(ENDING, board.turn()).await;
    Ok(())
}
