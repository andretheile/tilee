//! The installer of a Tilee of one's own, for somebody with a computer and no terminal. It sees to Docker, starts
//! the ready server's program (scripts/server) and shows what that says and asks as a page, which only this computer
//! can open: one tab to set it up, and one for each thing there is to look after. The questions themselves, and everything
//! that sets a server up or changes it, are the program's.

mod ai;
pub mod computer;
pub mod look;
mod official;
pub mod own_account;
pub mod own_linux;
pub mod own_place;
pub mod page;
pub mod setup;
pub mod talk;
