//! What an operator does about boards on the server itself.

use std::sync::Arc;

use tilee_kit::{Commands, Failed, Order};
use tilee_views::{Swept, Views};

use crate::handover::end_handover;
use crate::shelf::{on, sweep};

pub fn commands() -> Commands {
    Commands::new()
        .at(
            "end-handover <handle>",
            "End the wait for a workspace to take over the board the hub held, when its uploads cannot: its next upload is taken as it is, and the board the hub held is \
             kept for the person for 30 days.",
            end_handover,
        )
        .at(
            "gc-snapshots",
            "Remove the files that boards had in common and none uses any more, and say whether boards can share files on this disk. The hub does this itself every hour, \
             and it is safe while that runs.",
            gc_snapshots,
        )
}

async fn gc_snapshots(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let views = Arc::new(Views::new(&order.kit.settings.data_dir));
    let Swept { kept, removed, removed_bytes, leftovers } = sweep(&views).await?;
    order.say(format!("store: {kept} files kept; removed {removed} that no board uses ({removed_bytes} bytes) and {leftovers} leftovers of interrupted uploads"));
    order.say(match on(&views, Views::cannot_share).await? {
        None => "sharing: on".to_owned(),
        Some(why) => format!("sharing: off ({why}): every board keeps its own copies on this disk"),
    });
    Ok(())
}
