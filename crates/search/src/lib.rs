//! Finds by meaning what answers a request. A model turns every text into a vector; here is what stands
//! before and after it: the text of a tile that gets one (`prepare`), and the comparing (`Vectors`).

mod page;
mod reference;
mod text;
mod vectors;

pub use reference::reference;
pub use text::{PREPARATION, Prepared, prepare};
pub use vectors::{Found, LENGTH, Rule, Vectors};
