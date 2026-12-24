//! Tilee's Rust as the hub's Node process loads it: one addon for all of it, `hub/native/tilee.node`.
//!
//! Each part is a file here with the class or the functions the hub calls. It takes what Node gives,
//! calls the library that does the work, and gives the answer back; it decides nothing. What the hub's
//! TypeScript sees of a part is declared in `hub/src/native.ts`.
//!
//! A call that only computes answers at once. One that reads or writes a file, or takes long, answers
//! with a promise, and its work never runs on the hub's main loop.

// A test build leaves out what registers the functions with Node, and nothing else calls them.
#![cfg_attr(test, allow(dead_code))]

mod call;
mod events;
mod history;
mod search;
mod servers;
mod sites;
mod sqlite;
mod store;
mod views;
mod work;
mod zip;
