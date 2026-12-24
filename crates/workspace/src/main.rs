//! `tilee-workspace`: the programs of a workspace's container, each under a name of its own.
//!
//! The image has a link by each name to this file. `tilee-workspace <name> ...` starts one without its link.

use std::process::ExitCode;

#[cfg(target_os = "linux")]
fn main() -> ExitCode {
    let mut args = std::env::args_os();
    let called = args.next().unwrap_or_default();
    let mut args: Vec<_> = args.collect();
    let mut name = std::path::Path::new(&called).file_name().unwrap_or_default().to_string_lossy().into_owned();
    if name == "tilee-workspace" && !args.is_empty() {
        name = args.remove(0).to_string_lossy().into_owned();
    }
    tilee_workspace::program::run(&name, &args).unwrap_or_else(|| {
        eprintln!("tilee-workspace: there is no program {name:?}");
        ExitCode::from(2)
    })
}

#[cfg(not(target_os = "linux"))]
fn main() -> ExitCode {
    eprintln!("tilee-workspace runs only on Linux, in the workspace's image");
    ExitCode::FAILURE
}
