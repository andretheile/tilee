//! Where a check of an agent is led to from the page's origin, which shows whether the agent gets to another host as well.
//! The chat has the checks, and knows by the secret in the address which one it was.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::http::{StatusCode, Uri};
use axum::response::{IntoResponse as _, Response};
use axum::routing::get;
use tilee_chat::Chat;
use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::{Kit, Routes, Who};

use crate::instead::{Instead, TOO_OFTEN};

/// So often a client comes in a minute.
const A_MINUTE: usize = 120;

struct Led {
    kit: Arc<Kit>,
    chat: Chat,
    came: Rate<Client>,
}

pub(crate) fn routes(kit: &Arc<Kit>, chat: &Chat) -> Routes {
    let led = Led { kit: Arc::clone(kit), chat: chat.clone(), came: Rate::new(A_MINUTE, Duration::from_secs(60)).forgetting() };
    Routes::new().at("/probe/{secret}", Who::SERVICE, get(here).with_state(Arc::new(led)))
}

async fn here(State(led): State<Arc<Led>>, client: Client, uri: Uri) -> Response {
    if led.came.take(client, led.kit.clock.now()).is_err() {
        return Instead::TooOften(TOO_OFTEN).into_response();
    }
    // An agent reads this, and no person.
    if uri.path().strip_prefix("/probe/").is_some_and(|secret| led.chat.was_led_here(secret)) { "ok".into_response() } else { (StatusCode::NOT_FOUND, "not found").into_response() }
}
