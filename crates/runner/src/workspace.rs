//! A workspace's runner: its parts, put together, for as long as the workspace runs.

use tilee_log::Log;
use tilee_net::{Net, Parts};
use tilee_rules::abilities::Abilities;

use crate::hub::{Came, Hub};
use crate::repo::{Held, Repository};
use crate::reports::{Kind, Reporter, Reports};
use crate::secrets::Secrets;
use crate::settings::Settings;
use crate::triggers::{Kinds, Triggers};
use crate::users::Users;

const TRIGGERS: &str = "/api/workspace/triggers";
const SECRETS: &str = ".board/secrets.json";

/// Prepares the workspace, and then does what the hub asks for until it is dropped. It ends by itself only when the
/// workspace cannot be prepared.
pub async fn run(settings: &Settings, users: Users, log: &Log) -> Result<std::convert::Infallible, Box<dyn std::error::Error>> {
    let hub = Hub::new(Net::new(Parts::default())?, settings.hub.clone(), &settings.token)?;
    let repository = Repository::new(users.clone(), settings.repository.clone(), &settings.home, log.clone());
    let held = Held::on(&hub, log).await;
    repository.prepare(&settings.template, &settings.hub, held.as_ref()).await?;

    let reports = Reports::new(log.clone());
    let secrets = Secrets::open(settings.home.join(SECRETS), users.are_apart(), reports.clone(), log.clone())?;

    let mut reporter = Reporter::new(reports.clone(), hub.clone());
    reporter.add(Kind::Secrets, secrets.report());

    let mut kinds = Kinds::default();
    secrets.answer(&mut kinds);
    reporter.answer(&mut kinds);

    let all = reporter.kinds();
    let mut triggers = Triggers::new(kinds, hub.clone(), log.clone());
    let mut line = hub.line(TRIGGERS, &Abilities::default(), log.clone());
    log.info("runner.start", &[("dir", &settings.repository.display()), ("hub", &settings.hub)]);
    let mut sending = std::pin::pin!(reporter.send());
    loop {
        tokio::select! {
            came = line.next() => match came {
                Came::Connected => reports.anew(all.iter().copied()),
                Came::Asked(trigger) => triggers.take(trigger),
            },
            never = &mut sending => match never {},
        }
    }
}
