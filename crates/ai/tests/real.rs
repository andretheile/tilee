//! What no stand-in shows: llama.cpp as it was released for this kind of computer is fetched, starts and answers. It needs
//! the internet, so it runs by hand and in .github/workflows/ai-at-home.yml, there on Windows, macOS and Linux.

use tilee_ai::engine::{Engine, Start};
use tilee_ai::fetch::{AWAITED, Source, fetch};
use tilee_net::{Net, Parts};

/// Among the smallest that can read as much as the first question has.
const TINY: Source<'static> = Source {
    url: "https://huggingface.co/unsloth/SmolLM2-135M-Instruct-GGUF/resolve/9e6855bc4be717fca1ef21360a1db4b29d5c559a/SmolLM2-135M-Instruct-Q4_K_M.gguf",
    size: 105_454_144,
    sha256: "ed5fa30c487b282ec156c29062f1222e5c20875a944ac98289dbd242e947f747",
};

#[tokio::test]
#[ignore = "fetches llama.cpp and a small model"]
async fn llama_cpp_for_this_system_starts_and_answers() {
    let data = tempfile::tempdir().unwrap();
    let net = Net::new(Parts::default()).unwrap();
    let engine = Engine::get(&net, &data.path().join("llama.cpp"), AWAITED, |_, _| ()).await.unwrap();
    // It is there already.
    Engine::get(&net, &data.path().join("llama.cpp"), AWAITED, |_, _| ()).await.unwrap();
    println!("Graphics cards: {:?}", engine.cards().await.unwrap());

    let (file, log) = (data.path().join("tiny.gguf"), data.path().join("log"));
    fetch(&net, &TINY, &file, AWAITED, |_| ()).await.unwrap();
    let mut running = engine.start(&net, Start { file: &file, context: 4096, card: None, log: &log }).await.unwrap();
    let speed = async {
        running.is_ready().await?;
        running.asker().tries().await
    };
    let speed = speed.await.unwrap_or_else(|why| panic!("{why:#}\n{}", std::fs::read_to_string(&log).unwrap()));
    println!("{speed:?}");
    assert!(speed.reads > 0.0 && speed.writes > 0.0);
}
