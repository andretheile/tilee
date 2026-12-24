//! The writer of a file that a person attached to a message.
//!
//! The runner fetches the file and hands it to this program, which runs as `work`, so that the runner never
//! writes the file space with its own rights. Nothing outside `/files/uploads/<date>/` can be reached,
//! whatever the name: it is one part, and every folder on the way is opened without following a link.
//!
//! The bytes go into a new file of a random name and get their own by a second name for it, which never
//! replaces anything: a name that is taken gets `-2`, `-3`, ... before its extension. `script`, `job` and
//! every other user only read them.

use std::io::{Read, Write as _};

use nix::unistd::{Group, Uid, User};
use rustix::io::Errno;
use serde::{Deserialize, Serialize};

use crate::folder::{Folder, Kind, mounted, random_hex};
use crate::refusal::{About as _, Refusal, Result};

pub const MAX_SIZE: u64 = 25 * 1024 * 1024;
const FOLDER_MODE: u32 = 0o2755;
const FILE_MODE: u32 = 0o644;
/// The longest name, in characters and in bytes.
pub const NAME_CHARS: usize = 100;
pub const NAME_BYTES: usize = 240;
/// The image's file space, which has to be the prepared volume.
const FILES: &str = "/files";

#[derive(Debug, Serialize, Deserialize)]
pub struct Request {
    pub files: String,
    /// The day, as YYYY-MM-DD.
    pub date: String,
    /// Made safe by the runner; one that is not is refused.
    pub name: String,
    pub size: u64,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Written {
    pub path: String,
    pub name: String,
    pub size: u64,
}

pub fn write(request: &Request, bytes: &mut dyn Read) -> Result<Written> {
    let Request { files, date, name, size } = request;
    if !is_date(date) {
        return Err(Refusal::new("EINVAL", "the date must be YYYY-MM-DD"));
    }
    if *size > MAX_SIZE {
        return Err(Refusal::new("EFBIG", "larger than 25 MB"));
    }
    check_name(name)?;
    let uploads = folder_in(&file_space(files)?, "uploads", &format!("{files}/uploads"))?;
    let day = folder_in(&uploads, date, &format!("{files}/uploads/{date}"))?;
    let new = format!(".board-upload-{}.part", random_hex()?);
    let placed = receive(&day, &new, *size, bytes).and_then(|()| place(&day, &new, name));
    let _ = day.unlink(&new);
    let name = placed?;
    Ok(Written { path: format!("{}/uploads/{date}/{name}", files.trim_end_matches('/')), name, size: *size })
}

fn is_date(text: &str) -> bool {
    text.len() == 10 && text.bytes().enumerate().all(|(at, c)| if matches!(at, 4 | 7) { c == b'-' } else { c.is_ascii_digit() })
}

fn check_name(name: &str) -> Result<()> {
    if name.is_empty() {
        return Err(Refusal::new("EINVAL", "a file needs a name"));
    }
    if name.starts_with('.') || name.chars().any(|c| c == '/' || c.is_ascii_control()) {
        return Err(Refusal::new("EINVAL", format!("not a name the runner makes: {name:.120?}")));
    }
    if name.chars().count() > NAME_CHARS || name.len() > NAME_BYTES {
        return Err(Refusal::new("EINVAL", format!("the name is longer than {NAME_CHARS} characters")));
    }
    Ok(())
}

fn file_space(path: &str) -> Result<Folder> {
    if !path.starts_with('/') || path.contains('\0') {
        return Err(Refusal::new("EINVAL", "the file space must be an absolute path"));
    }
    let folder = Folder::open(path).about(format_args!("{path} is not a folder that can be opened"))?;
    if path == FILES {
        let entry = folder.entry()?;
        let group = Group::from_name("files")?.map(|group| group.gid.as_raw());
        if !mounted(FILES) || entry.uid() != 0 || Some(entry.gid()) != group {
            return Err(Refusal::new("ENOTMOUNTED", "/files is not the prepared file space (a volume of its own, root's and the group files')"));
        }
    }
    Ok(folder)
}

/// The folder `name`, made when it is missing, and refused when it is not a real folder of this user's.
fn folder_in(parent: &Folder, name: &str, shown: &str) -> Result<Folder> {
    match parent.make(name, 0o755) {
        Ok(()) | Err(Errno::EXIST) => {}
        Err(error) => return Err(error).about(shown),
    }
    match parent.look(name)?.map(|entry| entry.kind()) {
        Some(Kind::Folder) => {}
        Some(Kind::Link) => return Err(Refusal::new("ELOOP", format!("{shown} is a link, not a folder; nothing was written through it"))),
        _ => return Err(Refusal::new("ENOTDIR", format!("{shown} is not a folder"))),
    }
    let folder = parent.enter(name).about(format_args!("{shown} cannot be opened as a folder"))?;
    let entry = folder.entry()?;
    let me = rustix::process::geteuid().as_raw();
    if entry.uid() != me {
        let (owner, me) = (user_name(entry.uid()), user_name(me));
        return Err(Refusal::new("EPERM", format!("{shown} belongs to {owner}, not to {me}: move it aside, and the next upload makes a new one")));
    }
    if entry.mode() != FOLDER_MODE {
        folder.set_mode(FOLDER_MODE)?;
    }
    Ok(folder)
}

fn user_name(uid: u32) -> String {
    User::from_uid(Uid::from_raw(uid)).ok().flatten().map_or_else(|| format!("uid {uid}"), |user| user.name)
}

/// Takes in exactly `size` bytes.
fn receive(folder: &Folder, new: &str, size: u64, bytes: &mut dyn Read) -> Result<()> {
    let mut file = folder.new_file(new)?;
    let came = std::io::copy(&mut bytes.take(size + 1), &mut file)?;
    if came > size {
        return Err(Refusal::new("EFBIG", format!("more than the {size} bytes the hub named")));
    }
    if came < size {
        return Err(Refusal::new("EIO", format!("only {came} of the {size} bytes the hub named arrived")));
    }
    file.flush()?;
    rustix::fs::fchmod(&file, rustix::fs::Mode::from_raw_mode(FILE_MODE))?;
    Ok(file.sync_all()?)
}

/// Gives the received file its name, or the first free one after it.
fn place(folder: &Folder, new: &str, name: &str) -> Result<String> {
    for n in 1..1000 {
        let name = numbered(name, n);
        match folder.name_also(new, &name) {
            Ok(()) => return Ok(name),
            Err(Errno::EXIST) => {}
            Err(error) => return Err(error.into()),
        }
    }
    Err(Refusal::new("EEXIST", format!("no free name for {name}")))
}

/// `name` with `-n` before its extension, and still no longer than a name may be.
fn numbered(name: &str, n: u32) -> String {
    if n == 1 {
        return name.to_owned();
    }
    let extension = name.rfind('.').filter(|dot| *dot > 0 && name[*dot..].chars().count() <= 16);
    let (stem, extension) = name.split_at(extension.unwrap_or(name.len()));
    let end = format!("-{n}{extension}");
    let mut stem = stem.to_owned();
    while !stem.is_empty() && (stem.chars().count() + end.chars().count() > NAME_CHARS || stem.len() + end.len() > NAME_BYTES) {
        stem.pop();
    }
    let stem = Some(stem.trim_end_matches(' ')).filter(|stem| !stem.is_empty()).unwrap_or("upload");
    format!("{stem}{end}")
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::path::Path;

    use super::*;

    fn upload(files: &Path, name: &str, size: u64, bytes: &str) -> Result<Written> {
        write(&Request { files: files.to_str().unwrap().to_owned(), date: "2026-12-24".into(), name: name.into(), size }, &mut bytes.as_bytes())
    }

    #[test]
    fn a_file_gets_its_name_and_replaces_none() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(upload(dir.path(), "a list.csv", 3, "1;2").unwrap().name, "a list.csv");
        let second = upload(dir.path(), "a list.csv", 1, "x").unwrap();
        assert_eq!(second.name, "a list-2.csv");
        assert_eq!(fs::read_to_string(&second.path).unwrap(), "x");
        let day = dir.path().join("uploads/2026-12-24");
        assert_eq!(fs::read_to_string(day.join("a list.csv")).unwrap(), "1;2");
        assert_eq!(fs::metadata(day.join("a list.csv")).unwrap().permissions().mode() & 0o7777, FILE_MODE);
        assert_eq!(fs::metadata(&day).unwrap().permissions().mode() & 0o7777, FOLDER_MODE);
    }

    #[test]
    fn a_file_of_another_size_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert!(upload(dir.path(), "a", 3, "1234").unwrap_err().is("EFBIG"));
        assert!(upload(dir.path(), "a", 3, "12").unwrap_err().is("EIO"));
        assert_eq!(fs::read_dir(dir.path().join("uploads/2026-12-24")).unwrap().count(), 0);
    }

    #[test]
    fn a_name_or_a_folder_that_leads_elsewhere_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["", "../a", "a/b", ".hidden", "a\nb", &"a".repeat(101)] {
            assert!(upload(dir.path(), name, 0, "").unwrap_err().is("EINVAL"), "{name}");
        }
        symlink("/tmp", dir.path().join("uploads")).unwrap();
        assert!(upload(dir.path(), "a", 0, "").unwrap_err().is("ELOOP"));
    }

    #[test]
    fn a_number_never_makes_a_name_too_long() {
        assert_eq!(numbered("report.pdf", 12), "report-12.pdf");
        assert_eq!(numbered(".pdf", 2), ".pdf-2");
        let long = format!("{}.pdf", "ä".repeat(96));
        assert_eq!(numbered(&long, 2).chars().count(), NAME_CHARS);
        assert!(numbered(&long, 2).ends_with("ä-2.pdf"));
    }
}
