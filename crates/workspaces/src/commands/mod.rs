//! What an operator does about workspaces on the server itself.

mod sleeping;

use std::time::Duration;

use serde_json::Value;
use tilee_kit::{Answer, Commands, Everyone, Failed, Order, Refusal, Time, moment};
use tilee_rules::text;
use tilee_storage::WorkspaceMode;

use crate::jobs::{Job, Kind, State, Step};
use crate::machines::{self, Kept};
use crate::running::{self, Question};
use crate::socket;
use crate::tokens::{self, Whose};

/// How many of the jobs that ended are listed.
const ENDED: u32 = 20;
/// The machine that is meant when none is named: a server has one, as a rule.
const MAIN: &str = "main";
/// How long the running hub may take to hear of something.
const HEARS: Duration = Duration::from_secs(5);

pub fn commands() -> Commands {
    Commands::new()
        .at(
            "workspace-token <handle>",
            "Create a new workspace token and print it once. The previous token stops working, a token the person made too, and the account becomes managed: a \
             workspace the server runs.",
            make_token,
        )
        .at("revoke-token <handle>", "Revoke the workspace token without creating a new one. A connected runner is disconnected within a few seconds.", revoke_token)
        .at(
            "separate-users [<handle> on|off]",
            "Mark a workspace as running with separate users (on), or take the mark away (off); without a handle, list the marked workspaces. Secrets, Connect and \
             Check need the mark and the runner's report. scripts/add-workspace sets it.",
            separate_users,
        )
        .at(
            "provision <handle>",
            "Make the workspace of an account again, as \"Try again\" in the page's Accounts does, once its last try failed for good. Needs a provisioner \
             (PROVISIONER_SOCKET). Prints the new job's id.",
            provision,
        )
        .at("jobs", "List the jobs that make and remove workspaces: the open ones and the last 20 that ended, with their codes and messages.", jobs)
        .at(
            "provisioner-token [<machine>]",
            "Make the provisioner's token for that machine (main when not given) and print it once. The machine's earlier token stops working.",
            make_provisioner_token,
        )
        .at(
            "forget-inventory <machine>",
            "Forget the last inventory of a machine whose provisioner is gone for good (switched off, its machine renamed or replaced): the workspaces it named no \
             longer keep their handles taken, nor \"Removed\" refused in the administrators' list. Refused while that machine counts as connected (it reported \
             within the last 15 minutes). Its token stays.",
            forget_inventory,
        )
        .and(sleeping::commands())
}

async fn make_token(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let (handle, was) = (&account.handle, account.workspace_mode);
    let made = telling(&order, account.id, |everyone, id| {
        let before = everyone.workspace_token(id)?;
        let token = tokens::make(everyone, id, Whose::Servers)?;
        // A board on the hub waits then for the workspace to take it over.
        everyone.move_workspace(id, WorkspaceMode::Provisioned)?;
        Ok((token, before.is_some_and(|before| before.own)))
    });
    let (token, ended_their_own) = made.await?;
    order.out(token);
    order.say(format!("New workspace token for \"{handle}\". It is shown only this once; the previous token no longer works."));
    if ended_their_own {
        order.say(format!("It ends the token \"{handle}\" made for a workspace of their own; that workspace is disconnected within a few seconds."));
    }
    if was != WorkspaceMode::Provisioned {
        let was = if was == WorkspaceMode::Hub { "a board on the hub" } else { "an account with a workspace of its own" };
        order.say(format!("\"{handle}\" was {was}; it is managed now, a workspace the server runs, and uses a place (MAX_WORKSPACES)."));
    }
    // A workspace that the server runs reads its token from a file of its own and refuses one in its environment.
    order.say(format!(
        "Give it to its workspace on standard input: scripts/add-workspace {handle} --recreate --token-stdin writes it into the runner's own file. \
         scripts/add-workspace without --token-stdin makes a token itself and needs none from here."
    ));
    Ok(())
}

async fn revoke_token(order: Order) -> Result<(), Failed> {
    let handle = order.handle()?;
    let of = handle.clone();
    let account = order.kit.look_at_all(move |everyone| match everyone.called(&of)? {
        Some(account) => Ok(Some(account.id)),
        // scripts/remove-workspace revokes the token also of an account that was deleted.
        None if everyone.was_deleted(&of)? => Ok(None),
        None => Err(Refusal::missing("not_found", format!("there is no user \"{of}\""))),
    });
    let Some(account) = account.await? else {
        order.say(format!("\"{handle}\" was deleted; its workspace token ended with it, nothing to revoke."));
        return Ok(());
    };
    let had_one = telling(&order, account, |everyone, id| Ok(everyone.end_workspace_token(id, None)?)).await?;
    order.say(if had_one {
        format!("Revoked the workspace token of \"{handle}\". A connected runner is disconnected within a few seconds.")
    } else {
        format!("\"{handle}\" has no workspace token; nothing to revoke.")
    });
    Ok(())
}

async fn separate_users(order: Order) -> Result<(), Failed> {
    if let Ok([]) = order.words() {
        let marked = order.kit.look_at_all(|everyone| {
            let mut marked = everyone.db().prepare("SELECT handle, marked_at FROM separate_users JOIN users ON id = user_id ORDER BY user_id")?;
            let marked = marked.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
            Ok(marked.collect::<Result<Vec<_>, _>>()?)
        });
        let marked = marked.await?;
        if marked.is_empty() {
            order.say("No workspace is marked as running with separate users.");
        }
        for (handle, at) in marked {
            order.out(format!("{handle}  {}", moment(Some(&at))));
        }
        return Ok(());
    }
    let [handle, how] = order.words()?;
    let on = match how {
        "on" => true,
        "off" => false,
        _ => return Err(Failed::Misgiven("it is given a handle, and on or off".into())),
    };
    let account = order.account_of(handle).await?;
    let changed = telling(&order, account.id, move |everyone, id| tokens::mark(everyone, id, on)).await?;
    order.say(match (on, changed) {
        (true, true) => format!("Marked the workspace of \"{handle}\" as running with separate users. Secrets, Connect and Check open once its runner reports the same."),
        (true, false) => format!("The workspace of \"{handle}\" was marked already."),
        (false, true) => format!("Took the mark away from the workspace of \"{handle}\": it offers no secrets, Connect or Check."),
        (false, false) => format!("The workspace of \"{handle}\" was not marked."),
    });
    Ok(())
}

/// Does this with an account, and tells the running hub if the account's workspace is believed otherwise after it. One that
/// does not run has nobody to tell.
async fn telling<T: Send + 'static>(order: &Order, account: String, does: impl FnOnce(&Everyone<'_>, &str) -> Answer<T> + Send + 'static) -> Result<T, Failed> {
    let id = account.clone();
    let done = order.kit.change_all(move |everyone| {
        let before = tokens::believed_since(everyone, &id)?;
        let done = does(everyone, &id)?;
        Ok((done, tokens::believed_since(everyone, &id)? != before))
    });
    let (done, is_news) = done.await?;
    if is_news {
        _ = running::ask(&order.kit, &Question::Trusted { account }, HEARS).await;
    }
    Ok(done)
}

/// The running hub sees the new job within seconds.
async fn provision(order: Order) -> Result<(), Failed> {
    let account = order.account().await?;
    let handle = account.handle.clone();
    if socket::place(&order.env).map_err(|wrong| Failed::because(wrong.0))?.is_none() {
        return Err(Failed::because(format!("this server has no provisioner (PROVISIONER_SOCKET is not set): make the workspace with scripts/add-workspace {handle}")));
    }
    let Some(job) = order.kit.change_all(move |everyone| Job::queue_again(everyone, &account)).await? else {
        let why = "has not failed: it is still going, it ended well, or there was none (see: jobs)";
        return Err(Failed::because(format!("the last try to make the workspace of \"{handle}\" {why}")));
    };
    order.out(job);
    order.say(format!("Queued the workspace of \"{handle}\" again. The hub gives the job to the provisioner within seconds; follow it with: jobs"));
    Ok(())
}

async fn jobs(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let ([open, ended], machines) = order.kit.look_at_all(|everyone| Ok((Job::all(everyone, ENDED)?, Kept::all(everyone)?))).await?;
    list(&order, "Open jobs", &open, "No job is open.");
    list(&order, &format!("The last {ENDED} that ended"), &ended, "No job has ended yet.");
    if machines.is_empty() {
        order.out("No provisioner has a token yet: provisioner-token");
    }
    for machine in machines {
        let has = machine.said.as_ref().map(|said| &said["capacity"]).filter(|capacity| capacity.is_object()).map(|capacity| {
            let [workspaces, most, memory, budget] = ["workspaces", "maxWorkspaces", "memoryCommitted", "memoryBudget"].map(|name| match &capacity[name] {
                Value::String(size) => size.clone(),
                other => other.to_string(),
            });
            format!(": {workspaces} of {most} workspaces, memory {memory} of {budget}")
        });
        let (made, said) = (moment(Some(&machine.let_in_at)), moment(machine.said_at.as_deref()));
        order.out(format!("Provisioner {}: token made {made}, last inventory {said}{}", machine.name, has.unwrap_or_default()));
    }
    Ok(())
}

/// Lists jobs in columns, each with what its provisioner said below it.
fn list(order: &Order, title: &str, jobs: &[Job], none: &str) {
    order.out(format!("{title}:"));
    if jobs.is_empty() {
        return order.out(format!("  {none}"));
    }
    let mut rows = vec![["ID", "TYPE", "HANDLE", "STATE", "STEP", "CODE", "FAILED", "SINCE", "MACHINE"].map(ToOwned::to_owned)];
    rows.extend(jobs.iter().map(columns));
    let widths: [usize; 9] = std::array::from_fn(|at| rows.iter().map(|row| row[at].len()).max().unwrap_or_default());
    for (at, row) in rows.iter().enumerate() {
        let line: Vec<_> = row.iter().zip(widths).map(|(cell, width)| format!("{cell:width$}")).collect();
        order.out(format!("  {}", line.join("  ").trim_end()));
        let message = at.checked_sub(1).and_then(|at| jobs[at].message.as_deref()).unwrap_or_default();
        // It is safe for a terminal, also if it was kept before the hub saw to that.
        let message = text::spaced(message, text::is_hidden);
        if !text::trim(&message).is_empty() {
            order.out(format!("      {}", text::trim(&message)));
        }
    }
}

fn columns(job: &Job) -> [String; 9] {
    let time = |at: Option<Time>| moment(at.map(|at| at.to_string()).as_deref());
    let state = match job.state {
        State::Done if job.kind == Kind::Create => if job.ready_at.is_some() { "done, ready" } else { "done, waiting for its runner" }.to_owned(),
        State::Queued if job.until.is_some() => format!("queued until {}", time(job.until)),
        State::Held => format!("held until {}", if job.until.is_some() { time(job.until) } else { "released".to_owned() }),
        state => state.word().to_owned(),
    };
    let or_none = |word: Option<&str>| word.unwrap_or("-").to_owned();
    [
        job.id.clone(),
        job.kind.word().to_owned(),
        job.handle.clone(),
        state,
        or_none(job.step.map(Step::word)),
        or_none(job.code.as_deref()),
        job.attempts.to_string(),
        time(Some(job.since)),
        or_none(job.machine.as_deref()),
    ]
}

async fn make_provisioner_token(order: Order) -> Result<(), Failed> {
    let machine = if let Ok([]) = order.words() { MAIN.to_owned() } else { machine(order.words::<1>()?[0])? };
    let name = machine.clone();
    order.out(order.kit.change_all(move |everyone| machines::make_token(everyone, &name)).await?);
    order.say(format!("New provisioner token for the machine \"{machine}\". It is shown only this once; the machine's earlier token no longer works."));
    order.say("Give it to the provisioner as its token file (PROVISION_TOKEN_FILE); the hub takes it on PROVISIONER_SOCKET only.");
    Ok(())
}

async fn forget_inventory(order: Order) -> Result<(), Failed> {
    let [name] = order.words()?;
    let name = machine(name)?;
    let was = order.kit.change_all(move |everyone| machines::forget(everyone, &name)).await?;
    let (name, said, count) = (&was.name, moment(was.said_at.as_deref()), was.workspaces());
    order.say(format!(
        "Forgot the last inventory of the machine \"{name}\" (reported {said}, {count} {}). The handles it named are free of it, and \"Removed\" is no longer refused for \
         them. If its provisioner connects again, its next report names them again.",
        if count == 1 { "workspace" } else { "workspaces" }
    ));
    Ok(())
}

fn machine(name: &str) -> Result<String, Failed> {
    if machines::is_name(name) {
        return Ok(name.to_owned());
    }
    Err(Failed::Misgiven(format!("\"{name}\" is not a machine's name: 1 to 40 lowercase letters, digits, \"_\" and \"-\"")))
}
