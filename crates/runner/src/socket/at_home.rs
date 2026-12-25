//! The socket of a connector, where the scripts of a few tiles are all that there is.

use axum::extract::Request;
use axum::http::HeaderMap;
use axum::response::Response;
use tilee_log::Log;

use super::door::{Answers, Door, No, Peer, forbidden, is_of_script};
use crate::callers::Caller;

const WINDOW_END: &str = "/runner/window-end";

#[derive(Clone)]
pub struct AtHome(pub Door);

impl Answers for AtHome {
    async fn answer(&self, peer: &Peer, path: &str, request: Request) -> Result<Response, No> {
        let Self(door) = self;
        let caller = door.caller(peer).await;
        let own = caller.as_deref().and_then(|caller| if let Caller::Script(script) = caller { Some(&*script.tile) } else { None });
        match (caller.as_deref(), own) {
            (Some(caller), Some(_)) if path == WINDOW_END => door.end_window(caller, request.method()),
            (Some(caller @ Caller::Script(script)), _) if is_of_script(&script.tile, request.method(), path) => door.pass_on(caller, path, HeaderMap::new(), request).await,
            _ => {
                let why = caller.as_ref().map_or_else(|| "this process does not belong to a script that is going".to_owned(), ToString::to_string);
                let own = own.unwrap_or("<widget>");
                let said = format!(
                    "At the connector a tile's script reads and writes its own tile's data (bin/board data get {own}, bin/board data set {own}), says its lines in Today \
                     (bin/board now say {own}), updates its declared secrets (bin/board secret update) and ends its refresh window (bin/board window end); nothing else of \
                     bin/board works here."
                );
                Err(forbidden("not_at_connector", why, said))
            }
        }
    }

    fn log(&self) -> &Log {
        &self.0.log
    }
}
