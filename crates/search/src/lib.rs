//! Finds by meaning what answers a request. A model turned every text into a vector of length 1, so that
//! two texts are the closer in meaning the greater the cosine of theirs is; what is compared here are
//! only these numbers.

use std::collections::HashMap;

/// How many numbers a vector has.
pub const LENGTH: usize = 768;
const BYTES: usize = LENGTH * size_of::<f32>();

/// The vectors of things that can be found. One may have several, for its parts or its languages.
#[derive(Clone, Default)]
pub struct Vectors {
    names: Vec<String>,
    places: HashMap<String, usize>,
    /// Whose each vector is: a place in `names`.
    of: Vec<usize>,
    /// All of them, one after the other: a search reads them from front to back.
    numbers: Vec<f32>,
}

/// How well something answers a request, by its best vector.
#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub name: String,
    pub score: f64,
}

/// When something answers a request: from a score of `floor`, and `margin` above what texts that have
/// nothing to do with it score.
#[derive(Clone, Copy)]
pub struct Rule {
    pub floor: f64,
    pub margin: f64,
}

impl Vectors {
    /// Adds a vector of `name` as the database holds it, in little-endian; `false` for what is not one.
    pub fn add(&mut self, name: &str, stored: &[u8]) -> bool {
        if stored.len() != BYTES {
            return false;
        }
        let place = self.places.get(name).copied().unwrap_or_else(|| {
            self.names.push(name.to_owned());
            self.places.insert(name.to_owned(), self.names.len() - 1);
            self.names.len() - 1
        });
        self.of.push(place);
        self.numbers.extend(stored.as_chunks::<4>().0.iter().map(|number| f32::from_le_bytes(*number)));
        true
    }

    /// Everything in the set, by its best vector.
    pub fn score(&self, request: &[f32; LENGTH]) -> Vec<Found> {
        let mut best = vec![f64::NEG_INFINITY; self.names.len()];
        for (place, score) in self.of.iter().zip(self.scores(request)) {
            best[*place] = best[*place].max(score);
        }
        self.names.iter().zip(best).map(|(name, score)| Found { name: name.clone(), score }).collect()
    }

    /// What answers the request by `rule`, when texts that have nothing to do with it score `rest`.
    pub fn answers(&self, request: &[f32; LENGTH], rule: Rule, rest: f64) -> Vec<Found> {
        let mut best = HashMap::new();
        for (place, score) in self.of.iter().zip(self.scores(request)) {
            if score >= rule.floor && score - rest >= rule.margin {
                let known = best.entry(*place).or_insert(score);
                *known = known.max(score);
            }
        }
        best.into_iter().map(|(place, score)| Found { name: self.names[place].clone(), score }).collect()
    }

    /// The median score of the vectors; 0 without any.
    pub fn middle(&self, request: &[f32; LENGTH]) -> f64 {
        let mut scores: Vec<f64> = self.scores(request).collect();
        scores.sort_by(f64::total_cmp);
        match (scores.len() / 2, scores.len() % 2) {
            (0, 0) => 0.0,
            (half, 0) => f64::midpoint(scores[half - 1], scores[half]),
            (half, _) => scores[half],
        }
    }

    fn scores(&self, request: &[f32; LENGTH]) -> impl Iterator<Item = f64> {
        self.numbers.as_chunks::<LENGTH>().0.iter().map(|vector| f64::from(cosine(request, vector)))
    }
}

/// The cosine of two vectors of length 1. The sums are kept in lanes, which the compiler makes one
/// instruction for several numbers of.
fn cosine(a: &[f32; LENGTH], b: &[f32; LENGTH]) -> f32 {
    const LANES: usize = 16;
    let mut sums = [0.0; LANES];
    for (a, b) in a.as_chunks::<LANES>().0.iter().zip(b.as_chunks::<LANES>().0) {
        for lane in 0..LANES {
            sums[lane] += a[lane] * b[lane];
        }
    }
    sums.iter().sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A vector of length 1 that is `x` along one direction and the rest along another.
    fn at(x: f32) -> [f32; LENGTH] {
        let mut vector = [0.0; LENGTH];
        vector[3] = x;
        vector[700] = (1.0 - x * x).sqrt();
        vector
    }

    fn stored(vector: &[f32]) -> Vec<u8> {
        vector.iter().flat_map(|number| number.to_le_bytes()).collect()
    }

    fn set(entries: &[(&str, f32)]) -> Vectors {
        let mut set = Vectors::default();
        for (name, x) in entries {
            assert!(set.add(name, &stored(&at(*x))));
        }
        set
    }

    fn close(found: &[Found], expected: &[(&str, f64)]) {
        let mut found = found.to_vec();
        found.sort_by(|a, b| a.name.cmp(&b.name));
        assert_eq!(found.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), expected.iter().map(|e| e.0).collect::<Vec<_>>());
        for (found, (_, score)) in found.iter().zip(expected) {
            assert!((found.score - score).abs() < 1e-5, "{found:?} is not at {score}");
        }
    }

    #[test]
    fn scores_each_by_its_best_vector() {
        let own = set(&[("notes", 0.2), ("clock", 0.5), ("notes", 0.9), ("notes", -0.4)]);
        close(&own.score(&at(1.0)), &[("clock", 0.5), ("notes", 0.9)]);
        assert!(Vectors::default().score(&at(1.0)).is_empty());
    }

    #[test]
    fn answers_from_the_floor_and_the_margin_above_the_rest() {
        let library = set(&[("near", 0.9), ("near", 0.95), ("low", 0.6), ("level", 0.72)]);
        let rule = Rule { floor: 0.7, margin: 0.1 };
        close(&library.answers(&at(1.0), rule, 0.3), &[("level", 0.72), ("near", 0.95)]);
        close(&library.answers(&at(1.0), rule, 0.65), &[("near", 0.95)]);
    }

    #[test]
    fn the_middle_is_the_median() {
        assert!((set(&[("0", 0.9), ("1", 0.1), ("2", 0.3)]).middle(&at(1.0)) - 0.3).abs() < 1e-5);
        assert!((set(&[("0", 0.9), ("1", 0.1), ("2", 0.3), ("3", 0.5)]).middle(&at(1.0)) - 0.4).abs() < 1e-5);
        assert!(Vectors::default().middle(&at(1.0)).abs() < f64::EPSILON);
    }

    #[test]
    fn takes_nothing_that_is_no_vector() {
        let mut set = Vectors::default();
        assert!(!set.add("short", &[0; 4]));
        assert!(!set.add("long", &[0; BYTES + 4]));
        assert!(set.score(&at(1.0)).is_empty());
    }
}
