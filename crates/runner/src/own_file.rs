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

/// It was there and could not be read. It has been moved aside for somebody to look at.
#[derive(Debug, PartialEq, Eq)]
pub struct Broken;

/// What it held, if there was one.
pub type Held<T> = Result<Option<T>, Broken>;

impl<T: Serialize + DeserializeOwned> OwnFile<T> {
    /// Reads it. One that cannot be read is never written over.
    pub fn open(path: PathBuf, log: &Log) -> io::Result<(Self, Held<T>)> {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let read = match std::fs::read(&path) {
            Ok(text) => serde_json::from_slice(&text).map(Some).map_err(|error| error.to_string()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        };
        let held = match read {
            Ok(held) => Ok(held),
            Err(error) => {
                let aside = path.with_added_extension(format!("unreadable-{}", Time::from(SystemTime::now()).0));
                std::fs::rename(&path, &aside)?;
                log.warn("runner.file-unreadable", &[("file", &path.display()), ("error", &error), ("movedTo", &aside.display())]);
                Err(Broken)
            }
        };
        Ok((Self { path, holds: PhantomData }, held))
    }

    pub fn write(&self, value: &T) -> io::Result<()> {
        let mut text = serde_json::to_vec_pretty(value)?;
        text.push(b'\n');
        replace_for_good(&self.path, &text)
    }

    /// It holds nothing any more, whether there was one or not.
    pub fn remove(&self) -> io::Result<()> {
        std::fs::remove_file(&self.path).or_else(|error| if error.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(error) })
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

    #[derive(Debug, PartialEq, Serialize, Deserialize)]
    struct Kept {
        names: Vec<String>,
    }

    #[test]
    fn it_is_there_again_and_a_broken_one_is_kept_aside() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("own/kept.json");
        let log = Log::new(Box::new(drop));
        let (file, kept) = OwnFile::<Kept>::open(path.clone(), &log).unwrap();
        assert_eq!(kept, Ok(None));
        file.write(&Kept { names: vec!["a".into()] }).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(OwnFile::<Kept>::open(path.clone(), &log).unwrap().1, Ok(Some(Kept { names: vec!["a".into()] })));
        file.remove().unwrap();
        file.remove().unwrap();
        assert_eq!(OwnFile::<Kept>::open(path.clone(), &log).unwrap().1, Ok(None));
        std::fs::write(&path, "{ \"names\": ").unwrap();
        assert_eq!(OwnFile::<Kept>::open(path.clone(), &log).unwrap().1, Err(Broken));
        let left: Vec<_> = std::fs::read_dir(path.parent().unwrap()).unwrap().map(|entry| entry.unwrap().path()).collect();
        assert!(!path.exists() && left.len() == 1 && std::fs::read_to_string(&left[0]).unwrap() == "{ \"names\": ");
    }
}
