//! What an operator does about workspaces that sleep and wake, and what each is used for.

use std::time::Duration;

use tilee_kit::{Commands, Failed, Order};

use crate::holds;
use crate::jobs::{Job, State};
use crate::running::{self, Question};
use crate::sleep;

/// How long the running hub is waited for. A machine has as long to stop a workspace, once its runner said yes.
const WAIT: Duration = Duration::from_secs(90);
/// What a script is told with when something is so that it asked about, or was not done for a reason that is said.
const NO: u8 = 3;

pub(super) fn commands() -> Commands {
    Commands::new()
        .at(
            "workspaces",
            "Every workspace that sleeps or has slept: its state (awake, falling_asleep, asleep, waking), since when, why it last woke, how often it woke in the last \
             day, a wake that failed, and whether its account switched sleeping off.",
            workspaces,
        )
        .at(
            "sleep <handle> [--anyway]",
            "Put the workspace to sleep now, as the hub does after SLEEP_AFTER: only when nothing runs in it and no page of its account is open (the reasons are \
             printed otherwise, exit code 3). Waits up to 90 seconds. An account that switched sleeping off is refused unless --anyway.",
            sleep,
        )
        .at("wake <handle>", "Wake the workspace now. Waits up to 90 seconds; exit code 0 once its runner is connected, 3 when it does not wake.", wake)
        .at(
            "busy [<handle>]",
            "Whether a workspace is in use: a line for each reason, such as an agent's run, a job, or a routine that is due within 2 minutes, and exit code 3; \
             nothing and 0 when it is not. Without a handle, a line for each workspace that is. scripts/update-workspaces asks it.",
            busy,
        )
        .at(
            "hold <handle> --owner <word> [--minutes <n>] [--why export|import] [--renew] | --release [--owner <word>] | --check [--owner <word>]",
            "Keeps the hub from starting or stopping the workspace while its archive is written or read (scripts/export-workspace and scripts/import-workspace do it \
             themselves); --renew renews only a hold the owner has now, and --check says with exit code 3 that somebody else has one.",
            hold,
        )
}

async fn workspaces(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let lines = order.kit.look_at_all(sleep::listed).await?;
    if lines.is_empty() {
        order.out("No workspace has slept yet (or the server has no sleeping: PROVISIONER_SOCKET, SLEEP_AFTER, the provisioner's PROVISION_SLEEP).");
    }
    lines.into_iter().for_each(|line| order.out(line));
    Ok(())
}

async fn sleep(mut order: Order) -> Result<(), Failed> {
    let anyway = order.takes("--anyway");
    let account = order.account().await?;
    order.say(format!("Asked the running hub to put the workspace of {} to sleep.", account.handle));
    asks(&order, &account.id, Question::Sleep { account: account.id.clone(), anyway }, "asleep").await
}

async fn wake(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    order.say(format!("Asked the running hub to wake the workspace of {}.", account.handle));
    asks(&order, &account.id, Question::Wake { account: account.id.clone() }, "awake").await
}

/// Has the running hub do something, and says that it is so, or why not.
async fn asks(order: &Order, account: &str, question: Question, so: &str) -> Result<(), Failed> {
    match running::ask(&order.kit, &question, WAIT).await {
        Some(Ok(_)) => {
            order.out(so);
            Ok(())
        }
        Some(Err(why)) => {
            order.out(format!("not {so}: {why}"));
            Err(Failed::With(NO))
        }
        None => {
            let account = account.to_owned();
            let state = order.kit.look_at_all(move |everyone| sleep::state(everyone, &account)).await?;
            let state = state.word();
            order.out(format!(
                "No answer from the hub within {} seconds; the workspace is {state} now. Is the hub running? The command workspaces shows the state.",
                WAIT.as_secs()
            ));
            Err(Failed::With(1))
        }
    }
}

async fn busy(order: Order) -> Result<(), Failed> {
    let account = if let Ok([]) = order.words() { None } else { Some(order.account().await?.id) };
    let is_one = account.is_some();
    let said = running::ask(&order.kit, &Question::Busy { account }, WAIT).await;
    let uses = said.unwrap_or_else(|| Err("the hub does not answer: is it running?".to_owned())).map_err(Failed::Because)?;
    let is_busy = is_one && !uses.is_empty();
    uses.into_iter().for_each(|line| order.out(line));
    if is_busy { Err(Failed::With(NO)) } else { Ok(()) }
}

async fn hold(mut order: Order) -> Result<(), Failed> {
    let [release, check, renews] = ["--release", "--check", "--renew"].map(|switch| order.takes(switch));
    let (minutes, why, owner) = (order.value("--minutes")?, order.value("--why")?.unwrap_or_else(|| "export".to_owned()), order.value("--owner")?);
    let handle = order.handle()?;
    let (data, of) = (order.kit.settings.data_dir.clone(), handle.clone());
    if check {
        let held = order.kit.look_at_all(move |everyone| Ok(everyone.called(&of)?.and_then(|account| holds::on(&data, &account.id, everyone.now())))).await?;
        return match held {
            None => {
                order.out(format!("The workspace of \"{handle}\" is not held."));
                Ok(())
            }
            Some(hold) if owner.as_ref() == Some(&hold.owner) => {
                order.out(format!("Held by you until {}.", hold.until));
                Ok(())
            }
            Some(hold) => {
                order.say(format!("the workspace of \"{handle}\" is not to be touched now: {}", hold.why()));
                Err(Failed::With(NO))
            }
        };
    }
    if release {
        let by_you = if owner.is_some() { " by you" } else { "" };
        let released = order.kit.change_all(move |everyone| match everyone.called(&of)? {
            Some(account) => holds::release(everyone, &data, &account.id, owner.as_deref()),
            None => Ok(false),
        });
        order.out(if released.await? { format!("Released the workspace of \"{handle}\".") } else { format!("The workspace of \"{handle}\" was not held{by_you}.") });
        return Ok(());
    }
    let owner = owner.ok_or_else(|| Failed::Misgiven("it needs --owner <word>: the script that holds renews and releases it with the same word".to_owned()))?;
    if !(16..=64).contains(&owner.len()) || !owner.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')) {
        return Err(Failed::Misgiven("the owner of a hold is 16 to 64 letters, digits, - and _".to_owned()));
    }
    if !matches!(why.as_str(), "export" | "import") {
        return Err(Failed::Misgiven("--why is export or import".to_owned()));
    }
    let most = holds::LONGEST.as_secs() / 60;
    let minutes = minutes.map_or(Some(10), |minutes| minutes.parse().ok()).filter(|minutes| (1..=most).contains(minutes));
    let minutes = minutes.ok_or_else(|| Failed::Misgiven(format!("--minutes is more than 0 and at most {most}")))?;
    let account = order.account().await?;
    let taken = order.kit.change_all(move |everyone| {
        // What a machine does with it already ends first.
        let under_way = Job::open(everyone, &account.handle)?.filter(|job| job.state != State::Queued);
        if let Some(job) = under_way.filter(|_| holds::on(&data, &account.id, everyone.now()).is_none()) {
            return Ok(Err(job));
        }
        holds::take(everyone, &data, &account.id, &owner, &why, Duration::from_secs(minutes * 60), renews).map(Ok)
    });
    let no = match taken.await? {
        Err(job) => {
            let (kind, state) = (job.kind.word(), job.state.word());
            return Err(Failed::because(format!("a {kind} of the provisioner is under way for \"{handle}\" ({state}); try again when it has ended")));
        }
        Ok(Ok(hold)) => {
            order.out(format!(
                "Held the workspace of \"{handle}\" until {}: the hub neither starts nor stops it, gives the provisioner no job for it, and the scripts that would \
                 change it refuse.",
                hold.until
            ));
            return Ok(());
        }
        Ok(Err(Some(hold))) => format!("the workspace of \"{handle}\" is held already: {}", hold.why()),
        Ok(Err(None)) => format!("the workspace of \"{handle}\" is not held by you any more (released, or ended); not renewed"),
    };
    order.say(no);
    Err(Failed::With(NO))
}
