//! A text as the numbers that the model reads: Google's tokenizer of EmbeddingGemma 2, in as little memory as it can do with.
//!
//! The file names 262,144 pieces of text and, for 514,906 pairs of them, that they become one, the first pairs first. Of
//! all that only two things are asked later: which piece a single character is, and what becomes of a pair. So only these
//! are kept, in 10 MB; the library that reads every tokenizer there is takes 200 to 300 for the same file.
//!
//! What the file says beside that is written here as code: spaces are pieces of their own kind, a character without a
//! piece goes byte by byte, and every text gets a beginning and an end. The numbers are those of Google's file as long as
//! that is the one `docker/embed/model.json` names, which the check of the image holds ([`crate::gemma`]).

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::fmt;
use std::io::Read;

use anyhow::{Context as _, Result, ensure};
use serde::Deserialize;
use serde::de::{DeserializeSeed, Deserializer, Error, IgnoredAny, MapAccess, SeqAccess, Visitor};

/// What stands for a space.
const SPACE: char = '▁';

pub struct Tokens {
    characters: HashMap<char, u32>,
    /// The pieces for a character that has none, by byte.
    bytes: Box<[u32; 256]>,
    pairs: Pairs,
    /// The marks that a text may hold as they are, such as `<eos>`.
    marks: Vec<(String, u32)>,
    begins: u32,
    ends: u32,
}

/// What becomes of two pieces beside each other, in the order of the pairs.
#[derive(Default)]
struct Pairs {
    pairs: Vec<(u32, u32)>,
    /// Which comes first, and what both become.
    become_one: Vec<(u32, u32)>,
}

impl Pairs {
    fn of(mut all: Vec<((u32, u32), (u32, u32))>) -> Self {
        // Of a pair that is named twice the later one counts.
        all.sort_unstable_by_key(|&(pair, (rank, _))| (pair, Reverse(rank)));
        all.dedup_by_key(|(pair, _)| *pair);
        all.into_iter().unzip::<_, _, Vec<_>, Vec<_>>().into()
    }

    fn get(&self, left: u32, right: u32) -> Option<(u32, u32)> {
        self.pairs.binary_search(&(left, right)).ok().map(|at| self.become_one[at])
    }
}

impl From<(Vec<(u32, u32)>, Vec<(u32, u32)>)> for Pairs {
    fn from((mut pairs, mut become_one): (Vec<(u32, u32)>, Vec<(u32, u32)>)) -> Self {
        pairs.shrink_to_fit();
        become_one.shrink_to_fit();
        Self { pairs, become_one }
    }
}

/// A piece of the text on its way: which one it is, and its neighbours.
#[derive(Clone, Copy)]
struct Piece {
    is: u32,
    before: Option<u32>,
    after: Option<u32>,
    /// It is a part of the one before it now.
    is_gone: bool,
}

impl Tokens {
    /// Reads `tokenizer.json`.
    pub fn read(file: impl Read) -> Result<Self> {
        let File { added_tokens, model: Model { pieces, pairs } } = serde_json::from_reader(file).context("the tokenizer cannot be read")?;
        let named = |name: &str| pieces.get(name).copied().with_context(|| format!("the tokenizer has no {name}"));
        let mut bytes = Box::new([0; 256]);
        for (byte, piece) in bytes.iter_mut().enumerate() {
            *piece = named(&format!("<0x{byte:02X}>"))?;
        }
        let characters = pieces.iter().filter_map(|(text, &piece)| {
            let mut characters = text.chars();
            Some((characters.next().filter(|_| characters.next().is_none())?, piece))
        });
        let mut marks: Vec<_> = added_tokens.into_iter().map(|Mark { content, id }| (content, id)).collect();
        // The longest one that fits counts.
        marks.sort_by_key(|(mark, _)| Reverse(mark.len()));
        ensure!(marks.iter().all(|(mark, _)| mark.starts_with('<')), "the tokenizer has a mark that does not begin with <");
        Ok(Self { characters: characters.collect(), bytes, pairs: Pairs::of(pairs), marks, begins: named("<bos>")?, ends: named("<eos>")? })
    }

    /// The pieces of a text, at most so many, and whether it was cut for that.
    pub fn of(&self, text: &str, most: usize) -> (Vec<u32>, bool) {
        let mut all = vec![self.begins];
        let mut rest = text;
        while let Some((before, mark, after)) = self.next_mark(rest) {
            self.pieces(before, &mut all);
            all.push(mark);
            rest = after;
        }
        self.pieces(rest, &mut all);
        let is_cut = all.len() >= most;
        all.truncate(most - 1);
        all.push(self.ends);
        (all, is_cut)
    }

    /// The first mark in a text, with what is before and after it.
    fn next_mark<'a>(&self, text: &'a str) -> Option<(&'a str, u32, &'a str)> {
        text.match_indices('<').find_map(|(at, _)| {
            let (before, from) = text.split_at(at);
            self.marks.iter().find_map(|(mark, piece)| Some((before, *piece, from.strip_prefix(&mark[..])?)))
        })
    }

    /// Begins with a piece for each character, and makes one of two neighbours for as long as there is a pair for any. The
    /// pair that the tokenizer names first is the next one, and of several such the one furthest to the left.
    fn pieces(&self, text: &str, all: &mut Vec<u32>) {
        let mut line: Vec<Piece> = Vec::with_capacity(text.len());
        for character in text.chars() {
            let character = if character == ' ' { SPACE } else { character };
            match self.characters.get(&character) {
                Some(&piece) => add(&mut line, piece),
                None => character.encode_utf8(&mut [0; 4]).bytes().for_each(|byte| add(&mut line, self.bytes[usize::from(byte)])),
            }
        }
        let pair = |line: &[Piece], left: u32| {
            let right = line[left as usize].after?;
            let (rank, becomes) = self.pairs.get(line[left as usize].is, line[right as usize].is)?;
            Some(Reverse((rank, left, becomes)))
        };
        let mut next: BinaryHeap<_> = (0..line.len() as u32).filter_map(|left| pair(&line, left)).collect();
        while let Some(Reverse((_, left, becomes))) = next.pop() {
            let Piece { after: Some(right), is_gone: false, .. } = line[left as usize] else { continue };
            // One of the two may have become another one since.
            if pair(&line, left).is_none_or(|Reverse((_, _, now))| now != becomes) {
                continue;
            }
            let after = line[right as usize].after;
            line[right as usize].is_gone = true;
            line[left as usize].is = becomes;
            line[left as usize].after = after;
            if let Some(after) = after {
                line[after as usize].before = Some(left);
            }
            next.extend(line[left as usize].before.and_then(|before| pair(&line, before)));
            next.extend(pair(&line, left));
        }
        all.extend(line.iter().filter(|piece| !piece.is_gone).map(|piece| piece.is));
    }
}

fn add(line: &mut Vec<Piece>, piece: u32) {
    let at = line.len() as u32;
    let before = at.checked_sub(1);
    if let Some(before) = before {
        line[before as usize].after = Some(at);
    }
    line.push(Piece { is: piece, before, after: None, is_gone: false });
}

#[derive(Deserialize)]
struct File {
    added_tokens: Vec<Mark>,
    model: Model,
}

#[derive(Deserialize)]
struct Mark {
    content: String,
    id: u32,
}

/// The pairs are read against the pieces, so that their texts are never all in memory.
struct Model {
    pieces: HashMap<Box<str>, u32>,
    pairs: Vec<((u32, u32), (u32, u32))>,
}

impl<'de> Deserialize<'de> for Model {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        struct Reads;
        impl<'de> Visitor<'de> for Reads {
            type Value = Model;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a model of pieces and pairs")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Model, A::Error> {
                let mut model = Model { pieces: HashMap::new(), pairs: Vec::new() };
                while let Some(key) = map.next_key::<String>()? {
                    match &key[..] {
                        "vocab" => model.pieces = map.next_value()?,
                        "merges" => model.pairs = map.next_value_seed(PairsOf(&model.pieces))?,
                        _ => _ = map.next_value::<IgnoredAny>()?,
                    }
                }
                Ok(model)
            }
        }
        from.deserialize_map(Reads)
    }
}

struct PairsOf<'a>(&'a HashMap<Box<str>, u32>);

impl<'de> DeserializeSeed<'de> for PairsOf<'_> {
    type Value = Vec<((u32, u32), (u32, u32))>;

    fn deserialize<D: Deserializer<'de>>(self, from: D) -> Result<Self::Value, D::Error> {
        from.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for PairsOf<'_> {
    type Value = Vec<((u32, u32), (u32, u32))>;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("pairs of pieces that the vocabulary has")
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let piece = |text: &str| self.0.get(text).copied().ok_or_else(|| A::Error::custom("a pair of what is no piece"));
        let mut pairs = Vec::new();
        while let Some((mut left, right)) = seq.next_element::<(String, String)>()? {
            let pair = (piece(&left)?, piece(&right)?);
            left.push_str(&right);
            pairs.push((pair, (pairs.len() as u32, piece(&left)?)));
        }
        Ok(pairs)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// A tokenizer with these pieces beside the bytes and marks, and these pairs.
    fn tokens(pieces: &[&str], pairs: &[(&str, &str)]) -> (Tokens, HashMap<u32, String>) {
        let bytes = (0..256).map(|byte| format!("<0x{byte:02X}>"));
        let names: Vec<String> = ["<bos>", "<eos>", "<turn>", "<turn>s"].map(String::from).into_iter().chain(bytes).chain(pieces.iter().map(ToString::to_string)).collect();
        let vocab: serde_json::Map<_, _> = names.iter().enumerate().map(|(at, name)| (name.clone(), json!(at))).collect();
        let marks: Vec<_> = names[..4].iter().enumerate().map(|(at, name)| json!({ "id": at, "content": name, "special": true })).collect();
        let (vocab, marks, pairs) = (json!(vocab), json!(marks), json!(pairs));
        let text = format!(r#"{{"version":"1.0","added_tokens":{marks},"model":{{"type":"BPE","vocab":{vocab},"merges":{pairs}}}}}"#);
        (Tokens::read(text.as_bytes()).unwrap(), names.into_iter().enumerate().map(|(at, name)| (at as u32, name)).collect())
    }

    fn read(with: &(Tokens, HashMap<u32, String>), text: &str) -> String {
        with.0.of(text, 100).0.iter().map(|piece| &with.1[piece][..]).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn the_first_pair_counts_and_then_the_one_furthest_to_the_left() {
        let with = tokens(&["a", "b", "c", "▁", "ab", "bc", "abc", "aa", "▁a"], &[("b", "c"), ("a", "b"), ("a", "bc"), ("a", "a"), ("▁", "a")]);
        assert_eq!(read(&with, "abc"), "<bos> abc <eos>");
        assert_eq!(read(&with, "abab"), "<bos> ab ab <eos>");
        assert_eq!(read(&with, "aaa"), "<bos> aa a <eos>");
        assert_eq!(read(&with, " a ab"), "<bos> ▁a ▁ ab <eos>");
        assert_eq!(read(&with, ""), "<bos> <eos>");
    }

    #[test]
    fn a_character_without_a_piece_goes_byte_by_byte() {
        assert_eq!(read(&tokens(&["a"], &[]), "aé"), "<bos> a <0xC3> <0xA9> <eos>");
    }

    #[test]
    fn a_mark_in_a_text_is_the_mark_and_the_longest_one_counts() {
        let with = tokens(&["a", "<", "s"], &[]);
        assert_eq!(read(&with, "a<turn>a<<turn>s<"), "<bos> a <turn> a < <turn>s < <eos>");
    }

    #[test]
    fn a_text_that_is_too_long_is_cut_and_ends_all_the_same() {
        let (tokens, _) = tokens(&["a"], &[]);
        let long = |many| tokens.of(&"a".repeat(many), 6);
        assert_eq!((long(4).0.len(), long(4).1), (6, false));
        assert_eq!((long(5).0.len(), long(5).1, long(5).0[5]), (6, true, 1));
    }
}
