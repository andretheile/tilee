//! What no stand-in shows: llama.cpp as it was released for this kind of computer is fetched, starts and answers. It needs
//! the internet, so it runs by hand and in .github/workflows/ai-at-home.yml, there on Windows, macOS and Linux.

use tilee_ai::engine::{Engine, Start};
use tilee_ai::fetch::{Source, fetch};
use tilee_net::{Net, Parts};

/// The smallest that llama.cpp's own tests use. It writes nonsense.
const TINY: Source<'static> = Source {
    url: "https://huggingface.co/ggml-org/tiny-llamas/resolve/99dd1a73db5a37100bd4ae633f4cfce6560e1567/stories260K.gguf",
    size: 1_185_376,
    sha256: "047bf46455a544931cff6fef14d7910154c56afbc23ab1c5e56a72e69912c04b",
};

#[tokio::test]
#[ignore = "fetches llama.cpp and a small model"]
async fn llama_cpp_for_this_system_starts_and_answers() {
    let data = tempfile::tempdir().unwrap();
    let net = Net::new(Parts::default()).unwrap();
    let engine = Engine::get(&net, &data.path().join("llama.cpp")).await.unwrap();
    // It is there already.
    Engine::get(&net, &data.path().join("llama.cpp")).await.unwrap();
    println!("Graphics cards: {:?}", engine.cards().await.unwrap());

    let (file, log) = (data.path().join("tiny.gguf"), data.path().join("log"));
    fetch(&net, &TINY, &file, |_| ()).await.unwrap();
    let mut running = engine.start(&net, Start { file: &file, context: 4096, card: None, log: &log }).await.unwrap();
    let speed = async {
        running.is_ready().await?;
        running.asker().tries().await
    };
    let speed = speed.await.unwrap_or_else(|why| panic!("{why:#}\n{}", std::fs::read_to_string(&log).unwrap()));
    println!("{speed:?}");
    assert!(speed.reads > 0.0 && speed.writes > 0.0);
}
