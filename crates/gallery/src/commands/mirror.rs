//! `mirror`: the scripts of the code hosts that this hub keeps for tiles. They are not the library, which is what people
//! offered.

use tilee_kit::{Commands, Failed, Order};
use tilee_rules::text::visible;
use tilee_scripts::{Amount, Bounds, Reached, Stock, report};

use super::{lifts, mark, marks, or, takes_down};
use crate::takedowns::{Subject, Was};

/// How many of the accounts that hold and fetched the most are listed.
const LISTED: u32 = 10;

pub fn commands() -> Commands {
    Commands::new()
        .at(
            "mirror [list]",
            "The files of code hosts the hub keeps for tiles: what it keeps and fetched today against its bounds, the ten accounts that hold the most (their tiles \
             and their previews) and that fetched the most today, and what is blocked.",
            list,
        )
        .at(
            "mirror block <path>",
            "Take a file of the mirror down (/npm/..., /gh/..., /ajax/libs/...): its bytes go from the disk at once, under every path that has them, the hub answers \
             404 for it and never keeps those bytes again, and a tile that names it says so on its board.",
            block,
        )
        .at("mirror unblock <path>", "Lift the block, with the paths blocked for having its bytes: they are fetched again for whoever names them.", unblock)
}

async fn list(mut order: Order) -> Result<(), Failed> {
    order.takes("list");
    let [] = order.words()?;
    if order.env.get("TILE_LIBRARIES") == Some("direct") {
        order.say("TILE_LIBRARIES=direct: this hub keeps and serves no files of code hosts; what is listed was kept while TILE_LIBRARIES was hub.");
    }
    let (report, Bounds { own, shown, hub, .. }) = (report(&order.kit, LISTED).await?, Bounds::default());
    let Stock { kept, today } = report.hub;
    order.out(format!("Kept: {} files, {}.", part(kept.scripts, hub.kept.scripts), part_of_bytes(kept.bytes, hub.kept.bytes)));
    order.out(format!("Fetched today (UTC): {} fetches, {}.", part(today.scripts, hub.today.scripts), part_of_bytes(today.bytes, hub.today.bytes)));
    order.out("The last 20% of each is open only to accounts below 12.5% of their own bound.");

    order.out(format!("Holding the most (own tiles: bound {}; previews: bound {}):", files(own.kept), files(shown.kept)));
    let mut lines = Vec::new();
    for holder in report.holders {
        let more = |of: &Reached, whose: &str| mark(of.is_more, &format!("{whose} names reach more than their bound"));
        let marks = marks([more(&holder.own, "its tiles'"), more(&holder.shown, "its previews'")]);
        lines.push(format!("  {}  {}; previews {}{marks}", handle(&order, holder.account).await?, files(holder.own.kept), files(holder.shown.kept)));
    }
    order.out(or(&lines, "\n", "  nobody"));

    order.out(format!("Fetched the most today (own tiles: bound {}; previews: bound {}):", fetches(own.today), fetches(shown.today)));
    let mut lines = Vec::new();
    for fetcher in report.fetchers {
        lines.push(format!("  {}  {}; previews {}", handle(&order, fetcher.account).await?, fetches(fetcher.own), fetches(fetcher.shown)));
    }
    order.out(or(&lines, "\n", "  nobody"));

    if report.blocked.is_empty() {
        order.out("Blocked: nothing.");
    } else {
        order.out(format!("Blocked ({}):", report.blocked.len()));
    }
    report.blocked.iter().for_each(|blocked| order.out(visible(&format!("  {}", blocked.path))));
    Ok(())
}

async fn block(order: Order) -> Result<(), Failed> {
    let [path] = order.words()?;
    let down = takes_down(&order, Subject::Script(path.to_owned())).await?;
    let before = match down.was {
        Was::There => ": its bytes are removed",
        Was::Down => ": it was blocked already",
        Was::Absent => "",
    };
    order.say(format!("Blocked {path}{before}. The hub answers 404 for it and fetches it no more; a tile that names it says so on its board."));
    if !down.also.is_empty() {
        order.say(format!("Blocked with it, for having the same bytes: {}.", down.also.join(", ")));
    }
    if down.was == Was::There {
        order.say("The hub keeps these bytes under no other path either: a path fetched later with them is blocked too.");
    }
    Ok(())
}

async fn unblock(order: Order) -> Result<(), Failed> {
    let [path] = order.words()?;
    let up = lifts(&order, Subject::Script(path.to_owned())).await?;
    if up.is_empty() {
        return Err(Failed::Because(format!("\"{path}\" is not blocked")));
    }
    order.say(format!("Unblocked {}: fetched again for whoever names {}.", or(&up, ", ", ""), if up.len() == 1 { "it" } else { "them" }));
    Ok(())
}

async fn handle(order: &Order, account: String) -> Result<String, Failed> {
    let of = account.clone();
    let handle = order.kit.look_at_all(move |all| Ok(all.handle(&of)?)).await?;
    Ok(handle.unwrap_or(account))
}

fn files(of: Amount) -> String {
    format!("{} files, {}", of.scripts, megabytes(of.bytes))
}

fn fetches(of: Amount) -> String {
    format!("{} fetches, {}", of.scripts, megabytes(of.bytes))
}

fn part(of: i64, bound: i64) -> String {
    format!("{of} of {bound} ({}%)", percent(of, bound))
}

fn part_of_bytes(of: i64, bound: i64) -> String {
    format!("{} of {} ({}%)", megabytes(of), megabytes(bound), percent(of, bound))
}

fn percent(of: i64, bound: i64) -> i64 {
    (of * 200 / bound + 1) / 2
}

fn megabytes(bytes: i64) -> String {
    format!("{:.1} MB", bytes as f64 / f64::from(1024 * 1024))
}
