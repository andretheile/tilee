//! What a program needs to know that has somebody choose a model for this computer (`tilee-ai looks`).

use std::time::Duration;

use anyhow::Result;
use tilee_net::{Net, Url};
use tilee_setup::{Fits, Looking, Looks};
use tokio::time::timeout;

use crate::computer::Folder;
use crate::engine::{Card, Engine};
use crate::fetch::AWAITED;
use crate::models::{MODELS, Model};

/// The card, the models that fit it with the best one first, and the server that this computer is the AI of already. That one
/// goes on meanwhile. `tells` hears what it does, as somebody waits for it.
pub async fn looks(folder: &Folder, net: &Net, mut tells: impl FnMut(Looking)) -> Result<Looks> {
    let (serves, offline) = (folder.kept()?.server.map(|server| server.origin), !reaches_models(net).await);
    let engine = folder.path("llama.cpp");
    if offline && !Engine::is_in(&engine) {
        // Nothing can be said of the card, and nothing could run on it.
        return Ok(Looks { card: None, slow: false, models: Vec::new(), serves, offline });
    }
    let mut told = None;
    let engine = Engine::get(net, &engine, AWAITED, |bytes, of| {
        let megabytes = bytes / 1_000_000;
        if told.replace(megabytes) != Some(megabytes) {
            tells(Looking::Fetches { bytes, of });
        }
    });
    let engine = engine.await?;
    tells(Looking::Asks);
    let mut card = engine.cards().await?.into_iter().next();
    if let Some(card) = card.as_mut().filter(|_| serves.is_some()) {
        // Its own model may be on it, which makes room for the next one.
        card.free = card.all;
    }
    let slow = card.as_ref().is_some_and(Card::is_part_of_processor);
    let models = card.iter().flat_map(Model::all_for).map(|model| Fits { name: model.name.to_owned(), bytes: model.source.size, here: model.is_in(&folder.path("models")) });
    Ok(Looks { slow, models: models.collect(), card: card.map(|card| card.name), serves, offline })
}

/// Whether the place that has the models answers. Without a connection that is not known at once.
async fn reaches_models(net: &Net) -> bool {
    let place = MODELS.first().and_then(|model| model.source.url.parse::<Url>().ok());
    let Some((host, port)) = place.as_ref().and_then(|url| Some((url.host_str()?, url.port_or_known_default()?))) else { return false };
    matches!(timeout(Duration::from_secs(5), net.open(host, port)).await, Ok(Ok(_)))
}
