//! What stands in the chat although nobody asked for it.

use std::any::Any;

use serde_json::{Value, json};
use tilee_boards as boards;
use tilee_rules::say;
use tilee_workbench::NewConnector;
use tilee_workspaces::{Ended, Paired, RequestEnded};

use crate::hub::Hub;

/// The code of the last thing in Anna's chat, once this is news.
async fn after(hub: &Hub, news: &(impl Any + Clone + Send + Sync)) -> Value {
    hub.kit.tell(news);
    hub.kit.work.settled().await;
    let chat = hub.reads("assistant").await;
    let last = chat["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!((&last["role"], &last["notice"], &last["run"]), (&json!("notice"), &json!("workspace"), &Value::Null));
    last["textSaid"].clone()
}

#[tokio::test]
async fn a_person_reads_what_happens_to_their_workspace_and_their_board() {
    let hub = Hub::new().await;
    let anna = || "anna".into();
    assert_eq!(after(&hub, &Paired { account: anna() }).await, json!({ "code": "workspace.connected" }));
    let named = json!({ "code": "workspace.connector_connected", "values": { "name": "home" } });
    assert_eq!(after(&hub, &NewConnector { account: anna(), name: "home".into() }).await, named);
    assert_eq!(after(&hub, &RequestEnded { account: anna(), why: Ended::Failed }).await, json!({ "code": "workspace.request_failed" }));
    assert_eq!(after(&hub, &RequestEnded { account: anna(), why: Ended::Expired }).await, json!({ "code": "workspace.request_expired" }));
    let full = say!("workspace.uploads_full", holds = "501 MB", limit = "500 MB");
    let said = json!(full.said);
    assert_eq!(after(&hub, &boards::Notice { account: anna(), what: full }).await, said);

    // Nobody else does, and one of an account that is gone goes nowhere.
    hub.kit.tell(&Paired { account: "nobody".into() });
    hub.kit.work.settled().await;
    assert_eq!(hub.reads("assistant").await["messages"].as_array().unwrap().len(), 5);
    assert_eq!(hub.reads("builder").await["messages"], json!([]));
}
