//! `tilee-workspace`: the programs of a workspace's container, each under a name of its own.
//!
//! The image has a link by each name to this file. `tilee-workspace <name> ...` starts one without its link.

use std::process::ExitCode;

#[cfg(target_os = "linux")]
fn main() -> ExitCode {
    let mut args = std::env::args_os();
    let mut called = args.next().unwrap_or_default();
    let mut args: Vec<_> = args.collect();
    if std::path::Path::new(&called).ends_with("tilee-workspace") && !args.is_empty() {
        called = args.remove(0);
    }
    tilee_workspace::program::run(&called, &args).unwrap_or_else(|| {
        eprintln!("tilee-workspace: there is no program {}", called.display());
        ExitCode::from(2)
    })
}

#[cfg(not(target_os = "linux"))]
fn main() -> ExitCode {
    eprintln!("tilee-workspace runs only on Linux, in the workspace's image");
    ExitCode::FAILURE
}
