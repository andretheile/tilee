//! What another program hears of this computer before somebody chooses a model for it.
// There is no build of llama.cpp for a Mac with an Intel processor that Tilee knows (`ARCHIVE` in src/engine.rs).
#![cfg(all(unix, not(all(target_os = "macos", target_arch = "x86_64"))))]

use std::io;
use std::os::unix::fs::PermissionsExt as _;

use tilee_ai::computer::Folder;
use tilee_ai::looks::looks;
use tilee_ai::models::MODELS;
use tilee_net::{Lookup, Net, Parts};
use tokio::net::TcpListener;

/// Says which cards there are, as llama.cpp does.
const LLAMA: &str = "#!/bin/sh\necho 'Available devices:'\necho '  Vulkan0: NVIDIA GeForce RTX 4090 (24564 MiB, 23900 MiB free)'\n";

#[tokio::test]
async fn it_says_which_models_are_here_and_whether_others_can_be_fetched() {
    let place = tempfile::tempdir().unwrap();
    let folder = Folder::at(place.path().to_owned()).unwrap();
    let away = Net::new(Parts { lookup: Lookup::new(|_, _| async { Err(io::Error::other("no such host")) }), ..Parts::default() }).unwrap();
    // Nothing is here, and nothing can be fetched.
    let said = looks(&folder, &away).await.unwrap();
    assert!(said.offline && said.card.is_none() && said.models.is_empty());

    let engine = folder.path("llama.cpp").join(tilee_ai::engine::RELEASE);
    std::fs::create_dir_all(&engine).unwrap();
    std::fs::write(engine.join("llama-server"), LLAMA).unwrap();
    std::fs::set_permissions(engine.join("llama-server"), std::fs::Permissions::from_mode(0o755)).unwrap();
    let small = MODELS.last().unwrap();
    std::fs::create_dir(folder.path("models")).unwrap();
    std::fs::File::create(folder.path("models").join(small.file())).unwrap().set_len(small.source.size).unwrap();
    // This one is not all here yet.
    std::fs::write(folder.path("models").join(MODELS[0].file()), "a part").unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (out, here) = ("93.184.215.14:443".parse().unwrap(), listener.local_addr().unwrap());
    let there = Net::new(Parts { lookup: Lookup::new(move |_, _| async move { Ok(vec![out]) }), stands: [(out, here)].into(), ..Parts::default() }).unwrap();
    for (net, offline) in [(&away, true), (&there, false)] {
        let said = looks(&folder, net).await.unwrap();
        assert_eq!((said.offline, said.card.as_deref()), (offline, Some("NVIDIA GeForce RTX 4090")));
        let here: Vec<_> = said.models.iter().filter(|model| model.here).map(|model| &*model.name).collect();
        assert!(here == [small.name] && said.models.len() == MODELS.len(), "{said:?}");
    }
}
