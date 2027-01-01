//! Where Windows keeps its own programs.

use std::path::PathBuf;

/// One of Windows' programs by its full path. By its name alone, one of that name beside the program that starts it would
/// run first, and ours lie among somebody's downloads, where any page puts files.
pub fn of_windows(program: &str) -> PathBuf {
    let windows = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_owned());
    // The window for files is no part of the system's folder, as the others are.
    let folder = if program == "explorer.exe" { String::new() } else { r"System32\".to_owned() + if program == "powershell.exe" { r"WindowsPowerShell\v1.0\" } else { "" } };
    format!(r"{windows}\{folder}{program}").into()
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    #[test]
    fn they_are_where_windows_has_them() {
        let windows = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_owned());
        for (program, place) in [("reg.exe", r"System32\reg.exe"), ("powershell.exe", r"System32\WindowsPowerShell\v1.0\powershell.exe"), ("explorer.exe", "explorer.exe")] {
            let whole = of_windows(program);
            assert_eq!(whole, Path::new(&format!(r"{windows}\{place}")));
            assert!(!cfg!(windows) || whole.is_file(), "{}", whole.display());
        }
    }

    /// The name of every program of Windows is given to this function and to no other.
    #[test]
    fn neither_program_starts_one_by_its_name() {
        for of in ["installer", "ai"] {
            let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(of).join("src");
            let files: Vec<_> = std::fs::read_dir(folder).unwrap().map(|file| file.unwrap().path()).filter(|file| file.is_file()).collect();
            assert!(files.len() > 5);
            for file in files {
                let text = std::fs::read_to_string(&file).unwrap();
                for (number, line) in text.lines().enumerate() {
                    for (at, _) in line.match_indices(".exe\"") {
                        let (before, program) = line[..at].rsplit_once('"').unwrap();
                        // Docker's and our own are found in other ways, and have other letters in their names.
                        let is_windows = program != "docker" && program.bytes().all(|letter| letter.is_ascii_lowercase());
                        assert!(!is_windows || before.ends_with("of_windows("), "{}:{}: {program}.exe by its name", file.display(), number + 1);
                    }
                }
            }
        }
    }
}
