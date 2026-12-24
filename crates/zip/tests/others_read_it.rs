//! An archive as readers that are not ours have it: Python's `zipfile` and the system's `unzip`. A machine without one
//! of them says so, and the other still reads.

use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;
use std::process::Command;

use tilee_zip::{Archive, File};

/// Says each file of an archive: its name, its bytes as hexadecimal, its day and its mode. It fails when a sum is wrong.
const LISTS: &str = "
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for i in z.infolist():
    print(i.filename, z.read(i).hex() or '-', '%d-%02d-%02d' % i.date_time[:3], oct(i.external_attr >> 16), sep='\\t')
";

/// Bytes that no packing makes smaller.
fn noise() -> Vec<u8> {
    let next = |x: &mut u32| {
        *x = x.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        Some((*x >> 24) as u8)
    };
    std::iter::repeat_n((), 300_000).scan(7, |x, ()| next(x)).collect()
}

fn files() -> Vec<(&'static str, Vec<u8>, bool)> {
    vec![
        ("tiles/README.txt", "Hello\nHallo, Größe: ü\n".into(), false),
        ("tiles/notes/refresh.py", "#!/usr/bin/env python3\n".into(), true),
        ("tiles/notes/Straße und Café.md", "Ümlaute im Namen\n".into(), false),
        ("tiles/notes/empty.txt", Vec::new(), false),
        ("tiles/notes/noise.bin", noise(), false),
        ("data/notes.json", "{\"text\":\"the same again\"},".repeat(2000).into(), false),
    ]
}

/// An archive of these files, made in parts of so many.
fn archive(files: &[(&str, Vec<u8>, bool)], per: usize) -> Vec<u8> {
    let mut archive = Archive::new("2026-12-06").unwrap();
    let files: Vec<_> = files.iter().map(|(path, bytes, executable)| File { path, bytes, executable: *executable }).collect();
    let mut all: Vec<u8> = files.chunks(per).flat_map(|part| archive.part(part).unwrap()).collect();
    all.extend(archive.end().unwrap());
    all
}

/// A new folder of this test, which goes with the next run of the tests at the latest.
fn folder(name: &str) -> PathBuf {
    let folder = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    folder
}

/// What a program says, or nothing where it is not installed.
fn says(command: &mut Command) -> Option<String> {
    let ran = match command.output() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            eprintln!("{} is not installed here", command.get_program().display());
            return None;
        }
        ran => ran.unwrap(),
    };
    assert!(ran.status.success(), "{}", String::from_utf8_lossy(&ran.stderr));
    Some(String::from_utf8(ran.stdout).unwrap())
}

#[test]
fn it_is_the_same_in_parts_and_at_once_and_smaller_than_its_files() {
    let files = files();
    let whole = archive(&files, 100);
    assert!(whole == archive(&files, 2) && whole == archive(&files, 1));
    assert!(whole.len() < files.iter().map(|(_, bytes, _)| bytes.len()).sum());
}

#[test]
fn python_reads_every_file_with_its_name_day_and_mode() {
    let files = files();
    let file = folder("zip-python").join("a.zip");
    fs::write(&file, archive(&files, 4)).unwrap();
    let Some(listed) = says(Command::new("python3").args(["-I", "-X", "utf8", "-c", LISTS]).arg(&file)) else { return };
    let listed: Vec<Vec<&str>> = listed.lines().map(|line| line.split('\t').collect()).collect();
    assert_eq!(listed.len(), files.len());
    for (line, (path, bytes, executable)) in listed.iter().zip(&files) {
        let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        let mode = if *executable { "0o100755" } else { "0o100644" };
        assert!(line[..] == [*path, if hex.is_empty() { "-" } else { &hex }, "2026-12-06", mode], "{path}");
    }
}

#[test]
fn unzip_puts_every_file_where_its_name_says() {
    let files = files();
    let folder = folder("zip-unzip");
    let file = folder.join("a.zip");
    fs::write(&file, archive(&files, 3)).unwrap();
    if says(Command::new("unzip").arg("-q").arg(&file).arg("-d").arg(folder.join("out"))).is_none() {
        return;
    }
    for (path, bytes, executable) in &files {
        let there = folder.join("out").join(path);
        assert!(&fs::read(&there).unwrap() == bytes, "{path}");
        assert_eq!(fs::metadata(&there).unwrap().permissions().mode() & 0o111 != 0, *executable, "{path}");
    }
}
