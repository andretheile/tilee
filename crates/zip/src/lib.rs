//! Zip archives that are made in parts and sent while they are made. Every reader of zip files takes them:
//! names are UTF-8, a file is deflated where that makes it smaller, and one that may be run says so.
//! What they cannot be is larger than 4 GB or of more than 65,535 files, for which the format needs an
//! extension (ZIP64) that is not made here.

use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc};
use std::io::Write;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("the archive would need ZIP64, which is not made here")]
    TooLarge,
    #[error("{0} is not a day from 1980 to 2107")]
    NoDay(String),
}

pub type Result<T> = std::result::Result<T, Error>;

pub struct File<'a> {
    pub path: &'a str,
    pub bytes: &'a [u8],
    /// Whether it may be run.
    pub executable: bool,
}

/// An archive on its way: what is told of its files once they are all in it.
pub struct Archive {
    date: u16,
    written: u32,
    files: u16,
    directory: Vec<u8>,
}

/// Version 2.0 of the format reads it.
const NEEDS: u16 = 20;
/// Made on Unix, so that a reader takes the mode of a file from its record.
const MADE_BY: u16 = 3 << 8 | NEEDS;
const NAMES_ARE_UTF8: u16 = 1 << 11;
const STORED: u16 = 0;
const DEFLATED: u16 = 8;

impl Archive {
    /// An archive whose files are all of midnight of `day`, as in "2026-12-06".
    pub fn new(day: &str) -> Result<Self> {
        let date = date(day).ok_or_else(|| Error::NoDay(day.to_owned()))?;
        Ok(Self { date, written: 0, files: 0, directory: Vec::new() })
    }

    /// The next bytes of the archive, with `files`.
    pub fn part(&mut self, files: &[File]) -> Result<Vec<u8>> {
        let mut part = Vec::new();
        for file in files {
            self.add(&mut part, file)?;
        }
        self.written = self.written.checked_add(size(&part)?).ok_or(Error::TooLarge)?;
        Ok(part)
    }

    /// The last bytes: the directory of all files, which a reader begins with.
    pub fn end(self) -> Result<Vec<u8>> {
        let directory = size(&self.directory)?;
        self.written.checked_add(directory).ok_or(Error::TooLarge)?;
        let mut end = self.directory;
        put(&mut end, &[0x0605_4b50]);
        put16(&mut end, &[0, 0, self.files, self.files]);
        put(&mut end, &[directory, self.written]);
        put16(&mut end, &[0]);
        Ok(end)
    }

    fn add(&mut self, part: &mut Vec<u8>, file: &File) -> Result<()> {
        let at = self.written.checked_add(size(part)?).ok_or(Error::TooLarge)?;
        let name = u16::try_from(file.path.len()).map_err(|_| Error::TooLarge)?;
        let bytes = size(file.bytes)?;
        let mut crc = Crc::new();
        crc.update(file.bytes);
        let deflated = deflated(file.bytes);
        let (method, data) = if deflated.len() < file.bytes.len() { (DEFLATED, &deflated[..]) } else { (STORED, file.bytes) };

        // What stands both before the file and in the directory.
        let mut told = Vec::with_capacity(26);
        put16(&mut told, &[NEEDS, NAMES_ARE_UTF8, method, 0, self.date]);
        put(&mut told, &[crc.sum(), size(data)?, bytes]);
        put16(&mut told, &[name, 0]);

        put(part, &[0x0403_4b50]);
        part.extend_from_slice(&told);
        part.extend_from_slice(file.path.as_bytes());
        part.extend_from_slice(data);

        let mode: u32 = if file.executable { 0o100_755 } else { 0o100_644 };
        put(&mut self.directory, &[0x0201_4b50]);
        put16(&mut self.directory, &[MADE_BY]);
        self.directory.extend_from_slice(&told);
        put16(&mut self.directory, &[0, 0, 0]);
        put(&mut self.directory, &[mode << 16, at]);
        self.directory.extend_from_slice(file.path.as_bytes());
        self.files = self.files.checked_add(1).ok_or(Error::TooLarge)?;
        Ok(())
    }
}

fn deflated(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(bytes).and_then(|()| encoder.finish()).expect("memory takes every byte")
}

fn size(bytes: &[u8]) -> Result<u32> {
    u32::try_from(bytes.len()).map_err(|_| Error::TooLarge)
}

fn put(out: &mut Vec<u8>, numbers: &[u32]) {
    out.extend(numbers.iter().flat_map(|number| number.to_le_bytes()));
}

fn put16(out: &mut Vec<u8>, numbers: &[u16]) {
    out.extend(numbers.iter().flat_map(|number| number.to_le_bytes()));
}

/// A day as the format says it: the years since 1980, the month and the day in one number.
fn date(day: &str) -> Option<u16> {
    let mut numbers = day.splitn(3, '-').map(|number| number.parse::<u16>().ok());
    let (year, month, day) = (numbers.next()??, numbers.next()??, numbers.next()??);
    let known = (1980..=2107).contains(&year) && (1..=12).contains(&month) && (1..=31).contains(&day);
    known.then(|| (year - 1980) << 9 | month << 5 | day)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: File = File { path: "a", bytes: b"b", executable: false };

    #[test]
    fn says_where_it_cannot_go_on() {
        let nearly = |written| Archive { written, ..Archive::new("2026-12-06").unwrap() };
        assert!(matches!(nearly(u32::MAX - 10).part(&[FILE]), Err(Error::TooLarge)));
        assert!(matches!(nearly(u32::MAX).part(&[FILE]), Err(Error::TooLarge)));
        let mut full = Archive { files: u16::MAX, ..Archive::new("2026-12-06").unwrap() };
        assert!(matches!(full.part(&[FILE]), Err(Error::TooLarge)));
        for day in ["1979-12-31", "2026-13-01", "2026-01-32", "today", "2026-12"] {
            assert!(matches!(Archive::new(day), Err(Error::NoDay(_))), "{day}");
        }
    }
}
