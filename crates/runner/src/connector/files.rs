//! The files of a tile at a connector: exactly those to which its person said yes, which their digest names.

use std::fs::{self, Permissions};
use std::io;
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, chown};
use std::path::Path;

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use serde::Deserialize;
use serde_json::{Map, Value};
use tilee_disk::{Place, dir_is_real, names, write_new};
use tilee_rules::manifest::Refreshing;
use tilee_rules::names::TileName;
use tilee_rules::tile_files::{self, File as Listed};

use crate::scripts::{Program, not_startable};

/// How the hub sends them.
#[derive(Deserialize)]
pub struct Sent {
    files: Vec<SentFile>,
}

#[derive(Deserialize)]
struct SentFile {
    path: String,
    exec: bool,
    content: String,
}

/// All of a tile's files but its page.
pub struct Files(Vec<File>);

struct File {
    /// In the tile's folder.
    path: String,
    executable: bool,
    bytes: Vec<u8>,
}

impl Files {
    /// Those that the hub sent, or why none of them is taken.
    pub fn sent(Sent { files }: Sent, tile: &TileName, digest: &str) -> Result<Self, String> {
        let mut may = tile_files::Files::for_connector(tile);
        let file = |SentFile { path, exec, content }| {
            let bytes = BASE64_STANDARD.decode(content).map_err(|_| format!("the hub sent {path:?} in a form that nobody here can read"))?;
            may.add(&path, bytes.len() as u64).map_err(|fault| format!("the hub sent {path:?}: {fault}"))?;
            Ok(File { path, executable: exec, bytes })
        };
        let files = Self(files.into_iter().map(file).collect::<Result<_, String>>()?);
        let is = files.digest();
        if is != digest {
            return Err(format!("the files the hub sent have the digest {}, not {}, the one the person said yes to; nothing of them was written", short(&is), short(digest)));
        }
        Ok(files)
    }

    /// Those that were put in a folder for `group`; nothing when it is not there, or not as it was put there.
    pub fn in_folder(folder: &Path, group: Option<u32>) -> Option<Self> {
        fn add(files: &mut Vec<File>, folder: &Path, below: &str) -> Option<()> {
            for name in names(folder).ok()? {
                let (at, path) = (folder.join(&name), format!("{below}{name}"));
                if dir_is_real(&at) {
                    add(files, &at, &format!("{path}/"))?;
                    continue;
                }
                let is = fs::symlink_metadata(&at).ok().filter(fs::Metadata::is_file)?;
                files.push(File { path, executable: is.permissions().mode() & 0o100 != 0, bytes: fs::read(at).ok()? });
            }
            Some(())
        }
        let mut files = Vec::new();
        fs::symlink_metadata(folder).ok().filter(|is| is.is_dir() && group.is_none_or(|group| is.gid() == group))?;
        add(&mut files, folder, "")?;
        Some(Self(files))
    }

    pub fn digest(&self) -> String {
        let listed = self.0.iter().map(|File { path, executable, bytes }| Listed { path, executable: *executable, bytes });
        tile_files::digest(&listed.collect::<Vec<_>>())
    }

    /// Puts them in a tile's place, all in one step: a script finds the old ones or the new. Nobody but the runner can change
    /// them, and beside it only `group` can read them.
    pub fn put(&self, place: &Place, group: Option<u32>) -> io::Result<()> {
        let own = |path: &Path, mode| {
            if group.is_some() {
                chown(path, None, group)?;
            }
            fs::set_permissions(path, Permissions::from_mode(mode))
        };
        let new = place.begin()?;
        own(new.path(), 0o750)?;
        for File { path, executable, bytes } in &self.0 {
            let file = new.path().join(path);
            let folders: Vec<_> = file.ancestors().skip(1).take_while(|folder| *folder != new.path()).filter(|folder| !folder.exists()).collect();
            for folder in folders.into_iter().rev() {
                fs::create_dir(folder)?;
                own(folder, 0o750)?;
            }
            write_new(&file, bytes, false)?;
            own(&file, if *executable { 0o750 } else { 0o640 })?;
        }
        new.put_in_place()?.remove()
    }

    /// What pip is to install for them.
    pub fn requirements(&self) -> Option<String> {
        self.get("requirements.txt").map(|file| String::from_utf8_lossy(&file.bytes).into_owned())
    }

    /// The script that fetches the tile's contents, which is all of a tile that runs here; or why it cannot.
    pub fn script(&self, folder: &Path) -> Result<Refreshing, String> {
        let manifest = self.get("widget.json").and_then(|file| serde_json::from_slice::<Map<String, Value>>(&file.bytes).ok());
        let mut manifest = manifest.ok_or("the tile's widget.json cannot be read")?;
        // By this it is for a connector. The rest says what it says in a workspace.
        manifest.remove("runsAt");
        let refreshing = Refreshing::of(&manifest, folder).ok_or("the tile has no refresh script")??;
        let script = &refreshing.script;
        if refreshing.writes_files || script.uses_database || script.project.is_some() {
            return Err("a tile that runs at a connector has no file space, database or project".to_owned());
        }
        let program = script.program.strip_prefix(folder).ok().and_then(|path| self.get(path.to_str()?));
        let program = program.map(|file| Program { is_file: true, is_executable: file.executable });
        not_startable("refresh", script, program).map_or(Ok(refreshing), Err)
    }

    fn get(&self, path: &str) -> Option<&File> {
        self.0.iter().find(|file| file.path == path)
    }
}

/// The beginning of a digest, by which people tell one from another.
pub fn short(digest: &str) -> String {
    digest.chars().take(12).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn files(files: &[(&str, bool, &str)]) -> Files {
        Files(files.iter().map(|&(path, executable, text)| File { path: path.into(), executable, bytes: text.into() }).collect())
    }

    /// Sends these, for the digest of others.
    fn sends(files: &Files, digest: &str) -> Result<Files, String> {
        let file = |File { path, executable, bytes }: &File| json!({ "path": path, "exec": executable, "content": BASE64_STANDARD.encode(bytes) });
        let sent = json!({ "files": files.0.iter().map(file).collect::<Vec<_>>() });
        Files::sent(serde_json::from_value(sent).unwrap(), &"lamp".try_into().unwrap(), digest)
    }

    #[test]
    fn only_the_files_of_the_digest_are_taken() {
        let good = files(&[("widget.json", false, "{}"), ("lib/a.py", true, "1")]);
        assert_eq!(sends(&good, &good.digest()).unwrap().digest(), good.digest());
        let changed = files(&[("widget.json", false, "{}"), ("lib/a.py", false, "1")]);
        assert!(sends(&changed, &good.digest()).err().unwrap().starts_with(&format!(
            "the files the hub sent have the digest {}, not {}, ",
            short(&changed.digest()),
            short(&good.digest())
        )));
        for path in ["index.html", "../x", ".env", "/x", ""] {
            let wrong = files(&[(path, false, "")]);
            assert!(sends(&wrong, &wrong.digest()).err().unwrap().starts_with(&format!("the hub sent {path:?}: ")), "{path}");
        }
    }

    #[test]
    fn a_folder_holds_them_and_nothing_else() {
        let home = tempfile::tempdir().unwrap();
        let place = Place::new(home.path(), "lamp");
        assert!(Files::in_folder(&place.folder(), None).is_none());
        let first = files(&[("a.sh", true, "1"), ("lib/deep/b.txt", false, "2"), ("lib/c.txt", false, "3")]);
        first.put(&place, None).unwrap();
        assert_eq!(Files::in_folder(&place.folder(), None).unwrap().digest(), first.digest());
        let mode = |path: &str| fs::metadata(place.folder().join(path)).unwrap().permissions().mode() & 0o7777;
        assert_eq!(["", "a.sh", "lib/deep", "lib/c.txt"].map(mode), [0o750, 0o750, 0o750, 0o640]);

        let second = files(&[("a.sh", true, "2")]);
        second.put(&place, None).unwrap();
        assert_eq!(Files::in_folder(&place.folder(), None).unwrap().digest(), second.digest());
        assert_eq!(names(home.path()).unwrap(), ["lamp"]);
        std::os::unix::fs::symlink("/etc/passwd", place.folder().join("more")).unwrap();
        assert!(Files::in_folder(&place.folder(), None).is_none());
    }

    #[test]
    fn a_tile_says_which_of_its_files_runs() {
        let script = |manifest: Value, more: &[(&str, bool, &str)]| {
            let manifest = manifest.to_string();
            let all: Vec<_> = [("widget.json", false, &*manifest)].into_iter().chain(more.iter().copied()).collect();
            files(&all).script(Path::new("/w/lamp")).map(|refreshing| refreshing.script.program.display().to_string())
        };
        let refresh = |more: Value| {
            let mut manifest = json!({ "version": 1, "title": "A", "runsAt": "home", "refresh": { "command": "./a.sh now", "every": "1h" } });
            manifest["refresh"].as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            manifest
        };
        let program = [("a.sh", true, "")];
        assert_eq!(script(refresh(json!({})), &program), Ok("/w/lamp/a.sh".into()));
        let no = |why: &str| Err(why.to_owned());
        assert_eq!(script(refresh(json!({})), &[]), no("refresh script ./a.sh does not exist"));
        assert_eq!(script(refresh(json!({})), &[("a.sh", false, "")]), no("refresh script ./a.sh is not executable (chmod +x)"));
        assert_eq!(script(refresh(json!({ "every": "often" })), &program).unwrap_err().split(' ').next(), Some("\"refresh.every\""));
        for more in [json!({ "files": true }), json!({ "database": true })] {
            assert_eq!(script(refresh(more), &program), no("a tile that runs at a connector has no file space, database or project"));
        }
        assert_eq!(script(json!({ "version": 1, "title": "A" }), &program), no("the tile has no refresh script"));
        assert_eq!(script(json!(7), &program), no("the tile's widget.json cannot be read"));
    }
}
