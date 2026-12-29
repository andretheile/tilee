//! The models that a computer had before, each program played by a stand-in that says what the real one said (Ollama 0.40 and
//! llama.cpp b13741) or what its documentation has (LM Studio 0.4 and vLLM).

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{Value, json};
use tilee_ai::own::{Own, Program, Programs};
use tilee_net::{Net, Parts};
use tilee_stand_ins::{Asked, Reply, Web};

fn said(body: &Value) -> Reply {
    Reply::ok(body.to_string())
}

/// A program that has these answers, by path. Everything else it does not know.
async fn program(answers: impl Fn(&Asked) -> Option<Reply> + Send + Sync + 'static) -> Web {
    Web::start(None, move |asked| std::future::ready(answers(&asked).unwrap_or(Reply::status(404)))).await
}

fn programs<'a>(at: impl IntoIterator<Item = (Program, &'a Web)>) -> Programs {
    let net = Net::new(Parts::default()).unwrap();
    Programs::at(&net, at.into_iter().map(|(program, web)| (program, format!("http://{}/", web.address).parse().unwrap())))
}

fn own(program: Program, model: &str) -> Own {
    Own { program, model: model.to_owned().try_into().unwrap() }
}

const HELLO: &str = r#"{"choices":[{"index":0,"message":{"role":"assistant","content":"Hello!"},"finish_reason":"stop"}]}"#;

/// Ollama with one model of every kind, which has this context once it is loaded.
async fn ollama(context: Arc<AtomicU32>) -> Web {
    program(move |asked| match &asked.path[..] {
        "/api/tags" => Some(said(&json!({ "models": [
            { "name": "qwen3:8b", "model": "qwen3:8b", "size": 5_225_388_164_u64, "capabilities": ["completion", "tools", "thinking"], "details": { "context_length": 40_960 } },
            // It would send to Ollama's own computers what people write.
            { "name": "gpt-oss:120b-cloud", "model": "gpt-oss:120b-cloud", "remote_model": "gpt-oss:120b", "remote_host": "https://ollama.com:443", "capabilities": ["completion", "tools"] },
            { "name": "nomic-embed-text:latest", "model": "nomic-embed-text:latest", "capabilities": ["embedding"] },
            { "name": "gemma3:4b", "model": "gemma3:4b", "capabilities": ["completion", "vision"] },
        ] }))),
        "/api/ps" => Some(said(&json!({ "models": [{ "name": "qwen3:8b", "model": "qwen3:8b", "context_length": context.load(Ordering::Relaxed) }] }))),
        "/v1/chat/completions" => Some(Reply::ok(HELLO)),
        _ => None,
    })
    .await
}

#[tokio::test]
async fn it_finds_the_models_that_an_agent_can_work_with_on_this_computer() {
    let ollama = ollama(Arc::default()).await;
    let lm_studio = program(|asked| {
        (asked.path == "/api/v1/models").then(|| {
            said(&json!({ "models": [
                { "type": "llm", "key": "qwen/qwen3-30b", "loaded_instances": [], "capabilities": { "vision": false, "trained_for_tool_use": true } },
                { "type": "llm", "key": "old-7b", "loaded_instances": [], "capabilities": { "vision": false, "trained_for_tool_use": false } },
                { "type": "embedding", "key": "text-embedding-nomic", "loaded_instances": [] },
            ] }))
        })
    });
    let vllm = program(|asked| (asked.path == "/v1/models").then(|| said(&json!({ "data": [{ "id": "Qwen/Qwen3-14B", "owned_by": "vllm", "max_model_len": 40_960 }] }))));
    let llama = program(|asked| {
        (asked.path == "/v1/models")
            .then(|| said(&json!({ "data": [{ "id": r"C:\models\Muse-Glimmer.gguf", "owned_by": "llamacpp", "meta": { "n_ctx": 40_192, "n_ctx_train": 131_072 } }] })))
    });
    let (lm_studio, vllm, llama) = tokio::join!(lm_studio, vllm, llama);
    let all = [(Program::Ollama, &ollama), (Program::LmStudio, &lm_studio), (Program::Vllm, &vllm), (Program::LlamaCpp, &llama)];
    let found = programs(all).models().await;
    let expected = [(Program::Ollama, "qwen3:8b"), (Program::LmStudio, "qwen/qwen3-30b"), (Program::Vllm, "Qwen/Qwen3-14B"), (Program::LlamaCpp, "Muse-Glimmer")];
    assert_eq!(found, expected.map(|(program, model)| own(program, model)));
    // Each says of itself what it is, as something else may be at its address.
    assert_eq!(programs([(Program::Vllm, &llama), (Program::LlamaCpp, &vllm), (Program::LmStudio, &ollama)]).models().await, []);
}

#[tokio::test]
async fn it_answers_once_the_program_gives_it_enough_context() {
    let context = Arc::new(AtomicU32::new(4096));
    let ollama = ollama(context.clone()).await;
    let (programs, own) = (programs([(Program::Ollama, &ollama)]), own(Program::Ollama, "qwen3:8b"));
    let why = programs.loads(&own).await.err().unwrap().to_string();
    assert!(why.contains("4096 tokens in Ollama, and an agent needs 32768") && why.contains("OLLAMA_CONTEXT_LENGTH"), "{why}");
    context.store(65_536, Ordering::Relaxed);
    let (asker, has) = programs.loads(&own).await.unwrap();
    assert_eq!(has, 65_536);
    assert_eq!(asker.ask("{}".to_owned()).await.unwrap().bytes(1000).await.unwrap(), HELLO);
    // It was asked as an agent asks, and nothing says that there is a key.
    let asked = ollama.asked().into_iter().find(|asked| asked.path == "/v1/chat/completions").unwrap();
    let body: Value = serde_json::from_slice(&asked.body).unwrap();
    assert!(body["model"] == "qwen3:8b" && body["tools"][0]["type"] == "function" && asked.header("authorization").is_none(), "{body}");
}

#[tokio::test]
async fn it_says_what_a_program_has_against_an_agent() {
    for (error, why) in [
        (
            json!({ "error": { "message": "\"auto\" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set", "code": 400 } }),
            "--tool-call-parser to be set)",
        ),
        (json!({ "error": "model is not loaded" }), "model is not loaded)"),
        (json!({}), "does not say why)"),
    ] {
        let vllm = program(move |asked| match &asked.path[..] {
            "/v1/chat/completions" => Some(Reply::Answer { status: 400, headers: Vec::new(), body: error.to_string().into() }),
            _ => None,
        });
        let said = programs([(Program::Vllm, &vllm.await)]).loads(&own(Program::Vllm, "m")).await.err().unwrap().to_string();
        assert!(said.starts_with("vLLM does not answer an agent with m (status 400: ") && said.contains(why), "{said}");
    }
}
