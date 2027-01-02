//! The models that this program knows, each a file that somebody published for llama.cpp, with its checksum. All of them may
//! be used and passed on by anybody (Apache 2.0), and all can call tools, which an agent does all the time.

use std::path::Path;

use tilee_rules::agents::ServedName;

use crate::engine::Card;
use crate::fetch::Source;

/// A model, with as much context as fits beside it.
#[derive(Debug, PartialEq, Eq)]
pub struct Model {
    pub name: &'static str,
    /// Of the file, on Hugging Face at a commit of its repository.
    pub source: Source<'static>,
    /// How many MiB of a graphics card, or of what a Mac gives to its own, it takes with its context.
    pub needs: u64,
    /// How many tokens a conversation and its next answer have together.
    pub context: u32,
}

/// The better ones first.
pub static MODELS: [Model; 4] = [
    // 4 bits for each of its numbers.
    Model {
        name: "Muse-Glimmer-1.5-30B",
        source: Source {
            url: "https://huggingface.co/bartowski/Muse-Glimmer-1.5-30B-GGUF/resolve/3c3ccdaf7ac7a143554f67852ad2979e7ceb3733/Muse-Glimmer-1.5-30B-Q4_K_S.gguf",
            size: 16_320_967_296,
            sha256: "67f5aeda6a2113bdbeba16593df17464cbd651be96962b8e7c10100a7ac8167d",
        },
        needs: 17_600,
        context: 65_536,
    },
    // 3 bits. It is the one that was measured with Tilee, on a card with 16 GB (eval/REPORT-2026-12-20.md).
    Model {
        name: "Muse-Glimmer-1.5-30B-3bit",
        source: Source {
            url: "https://huggingface.co/bartowski/Muse-Glimmer-1.5-30B-GGUF/resolve/3c3ccdaf7ac7a143554f67852ad2979e7ceb3733/Muse-Glimmer-1.5-30B-IQ3_XS.gguf",
            size: 12_315_050_368,
            sha256: "45708afc61fe970293bd0477702e6cfce76f798285bb452c901b4a3d06f06d09",
        },
        needs: 13_400,
        context: 49_152,
    },
    // For a card with 10 or 12 GB, and a Mac with 16.
    Model {
        name: "Qwen3.5-9B",
        source: Source {
            url: "https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/3885219b6810b007914f3a7950a8d1b469d598a5/Qwen3.5-9B-Q4_K_M.gguf",
            size: 5_680_522_464,
            sha256: "03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8",
        },
        needs: 8_600,
        context: 65_536,
    },
    // For a card with 8.
    Model {
        name: "Qwen3.5-4B",
        source: Source {
            url: "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_K_M.gguf",
            size: 2_740_937_888,
            sha256: "00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4",
        },
        needs: 5_900,
        context: 65_536,
    },
];

impl Model {
    /// Those that this card can have, the best one first.
    pub fn all_for(card: &Card) -> Vec<&'static Self> {
        let mut fit: Vec<_> = MODELS.iter().filter(|model| model.needs <= card.free).collect();
        // Of a slow one's memory there is mostly enough for all of them, and only the smallest is of any use there.
        if card.is_part_of_processor() {
            fit = fit.pop().into_iter().collect();
        }
        fit
    }

    /// The best one for this card, if there is one.
    pub fn for_card(card: &Card) -> Option<&'static Self> {
        Self::all_for(card).first().copied()
    }

    pub fn called(name: &str) -> Option<&'static Self> {
        MODELS.iter().find(|model| model.name.eq_ignore_ascii_case(name))
    }

    /// Its name for the server.
    pub fn served(&self) -> ServedName {
        ServedName::try_from(self.name).expect("the names above are names of models")
    }

    pub fn file(&self) -> &'static str {
        self.source.url.rsplit('/').next().unwrap_or_default()
    }

    /// Whether all of it is in this folder.
    pub fn is_in(&self, folder: &Path) -> bool {
        std::fs::metadata(folder.join(self.file())).is_ok_and(|there| there.len() == self.source.size)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_model_is_fetched_at_a_fixed_state_and_leaves_room_for_its_context() {
        for model in &MODELS {
            assert_eq!(&*model.served(), model.name);
            let commit = model.source.url.split('/').nth(6).unwrap();
            assert!(commit.len() == 40 && commit.bytes().all(|b| b.is_ascii_hexdigit()), "{}", model.name);
            assert!(model.source.url.starts_with("https://huggingface.co/") && model.source.sha256.len() == 64 && model.file().ends_with(".gguf"));
            // An agent is told some 15,000 tokens before anything is asked of it.
            assert!(model.needs * 1024 * 1024 > model.source.size + (1 << 30) && model.context >= 32_768, "{}", model.name);
        }
        assert!(MODELS.is_sorted_by(|better, other| better.needs > other.needs));
    }

    #[test]
    fn a_computer_gets_the_best_model_that_fits() {
        let of = |name: &str, free| Model::for_card(&Card { id: "Vulkan0".into(), name: name.into(), all: free, free }).map(|model| model.name);
        let name = |free| of("NVIDIA GeForce RTX 4070", free);
        // What is free of cards with 24, 16, 12, 8 and 6 GB beside a desktop, and what a Mac with 16 and 24 GB gives.
        let cards = [23_000, 14_900, 11_200, 7_100, 5_200].map(name);
        assert_eq!(cards, [Some("Muse-Glimmer-1.5-30B"), Some("Muse-Glimmer-1.5-30B-3bit"), Some("Qwen3.5-9B"), Some("Qwen3.5-4B"), None]);
        assert_eq!([10_922, 16_384].map(name), [Some("Qwen3.5-9B"), Some("Muse-Glimmer-1.5-30B-3bit")]);
        assert_eq!(of("Intel(R) UHD Graphics 770", 31_000), Some("Qwen3.5-4B"));
    }
}
