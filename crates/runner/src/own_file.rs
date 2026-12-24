//! What the runner itself keeps from one start to the next: files of JSON in its own home, which nobody else can enter.

use std::io;
use std::marker::PhantomData;
use std::path::PathBuf;
use std::time::SystemTime;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tilee_clock::Time;
use tilee_disk::replace_for_good;
use tilee_log::Log;

/// One of them. It is written whole or not at all, and is on the disk once it is written.
pub struct OwnFile<T> {
    path: PathBuf,
    holds: PhantomData<fn() -> T>,
}

impl<T: Serialize + DeserializeOwned + Default> OwnFile<T> {
    /// Reads it. One that cannot be read is moved aside for somebody to look at, and never written over.
    pub fn open(path: PathBuf, log: &Log) -> io::Result<(Self, T)> {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let read = match std::fs::read(&path) {
            Ok(text) => serde_json::from_slice(&text).map_err(|error| error.to_string()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(T::default()),
            Err(error) => Err(error.to_string()),
        };
        let value = match read {
            Ok(value) => value,
            Err(error) => {
                let aside = path.with_added_extension(format!("unreadable-{}", Time::from(SystemTime::now()).0));
                std::fs::rename(&path, &aside)?;
                log.warn("runner.file-unreadable", &[("file", &path.display()), ("error", &error), ("movedTo", &aside.display())]);
                T::default()
            }
        };
        Ok((Self { path, holds: PhantomData }, value))
    }

    pub fn write(&self, value: &T) -> io::Result<()> {
        let mut text = serde_json::to_vec_pretty(value)?;
        text.push(b'\n');
        replace_for_good(&self.path, &text)
    }
}

/// The version that each of these files names. A file of another version is not read.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(try_from = "u32", into = "u32")]
pub struct VersionOne;

impl From<VersionOne> for u32 {
    fn from(_: VersionOne) -> Self {
        1
    }
}

impl TryFrom<u32> for VersionOne {
    type Error = String;

    fn try_from(version: u32) -> Result<Self, String> {
        if version == 1 { Ok(Self) } else { Err(format!("it is of version {version}, not 1")) }
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt as _;

    use super::*;

    #[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
    struct Kept {
        names: Vec<String>,
    }

    #[test]
    fn it_is_there_again_and_a_broken_one_is_kept_aside() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("own/kept.json");
        let log = Log::new(Box::new(drop));
        let (file, kept) = OwnFile::<Kept>::open(path.clone(), &log).unwrap();
        assert_eq!(kept, Kept::default());
        file.write(&Kept { names: vec!["a".into()] }).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(OwnFile::<Kept>::open(path.clone(), &log).unwrap().1.names, ["a"]);
        std::fs::write(&path, "{ \"names\": ").unwrap();
        assert_eq!(OwnFile::<Kept>::open(path.clone(), &log).unwrap().1, Kept::default());
        let left: Vec<_> = std::fs::read_dir(path.parent().unwrap()).unwrap().map(|entry| entry.unwrap().path()).collect();
        assert!(!path.exists() && left.len() == 1 && std::fs::read_to_string(&left[0]).unwrap() == "{ \"names\": ");
    }
}
