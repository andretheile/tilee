use anyhow::Result;
use aws_lc_rs::digest::{SHA256, digest};

use crate::{LENGTH, MOST_TOKENS, Made, Model, Task};

/// Vectors of a text's words by their hash, for tests and development (`EMBED_BACKEND=hash`). The same words always have the
/// same vector, and texts with words in common are close to each other. `e2e/api/support/search-service.ts` makes the same.
pub struct Hashed;

impl Model for Hashed {
    fn name(&self) -> &str {
        "hash"
    }

    fn vector(&self, _: Task, text: &str) -> Result<Made> {
        let text = text.to_lowercase();
        let words: Vec<_> = text.split(|character: char| !character.is_alphanumeric() && character != '_').filter(|word| !word.is_empty()).collect();
        let mut vector = vec![0_f32; LENGTH];
        for word in words.iter().take(MOST_TOKENS) {
            let hash = digest(&SHA256, word.as_bytes()).as_ref().iter().take(8).rev().fold(0_u64, |hash, &byte| hash << 8 | u64::from(byte));
            vector[(hash % LENGTH as u64) as usize] += if hash >> 63 == 1 { 1.0 } else { -1.0 };
        }
        let length = vector.iter().map(|number| number * number).sum::<f32>().sqrt();
        if length > 0.0 {
            vector.iter_mut().for_each(|number| *number /= length)
        } else {
            vector[0] = 1.0
        }
        Ok(Made { vector, tokens: words.len().min(MOST_TOKENS), is_cut: words.len() > MOST_TOKENS })
    }
}
