//! What a computer trusts that gets the AI of a server at home, whose certificate comes from an authority of its own.

use std::net::SocketAddr;

use tilee_ai::hub::{NoAuthority, authority_of};
use tilee_net::{Lookup, Net, Parts};
use tilee_rules::computer::Code;
use tilee_rules::hash::Sha256;
use tilee_stand_ins::{Reply, Web};

#[tokio::test]
async fn it_trusts_the_authority_that_the_code_names_and_no_other() {
    let server = Web::start(None, |_| async { Reply::ok("its file") }).await;
    let usual: SocketAddr = "192.0.2.7:80".parse().unwrap();
    let net = Net::new(Parts { lookup: Lookup::new(move |_, _| async move { Ok(vec![usual]) }), stands: [(usual, server.address)].into(), ..Parts::default() }).unwrap();
    let code = |authority| Code { origin: "https://pc.fritz.box".into(), secret: "a".repeat(43), authority };

    assert_eq!(authority_of(&net, &code(None)).await.unwrap(), None);
    assert!(server.asked().is_empty());
    assert_eq!(authority_of(&net, &code(Some(Sha256::of("its file")))).await.unwrap().as_deref(), Some("its file"));
    assert_eq!(server.asked()[0].path, "/tilee.crt");
    assert!(matches!(authority_of(&net, &code(Some(Sha256::of("another")))).await, Err(NoAuthority::Another)));
}
