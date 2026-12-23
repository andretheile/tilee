//! `tilee-front <folder>`: the hub starts it, with the folder of its sockets.

use std::path::PathBuf;
use std::process::ExitCode;

use tilee_log::Log;

/// Passing on takes little; more threads than this would only cost a large machine memory.
const MOST_THREADS: usize = 4;

fn main() -> ExitCode {
    let Some(folder) = std::env::args_os().nth(1).map(PathBuf::from) else {
        eprintln!("usage: tilee-front <folder>  (the hub starts it: FRONT_PROGRAM in docs/rust.md)");
        return ExitCode::from(2);
    };
    let log = Log::to_stdout();
    let threads = std::thread::available_parallelism().map_or(1, |cores| cores.get().min(MOST_THREADS));
    let ran = tokio::runtime::Builder::new_multi_thread().worker_threads(threads).enable_all().build().map_err(anyhow::Error::from).and_then(|runtime| {
        let ran = runtime.block_on(tilee_front::run(&folder, log.clone()));
        // What still runs goes with the process.
        runtime.shutdown_background();
        ran
    });
    match ran {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            log.warn("front.failed", &[("error", &format!("{error:#}"))]);
            ExitCode::FAILURE
        }
    }
}
