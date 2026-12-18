//! Git worktrees: one per session that asks for it, and a throwaway one per sub-agent, whose
//! work comes back to the project as a patch. A remote project's (`ssh://`) are in `remote`.

mod carry;
mod export;
mod git;
mod handoff;
mod keys;
mod lock;
mod merge;
mod paths;
mod pool;
mod remote;
mod seed;
mod session;
mod subagent;
#[cfg(test)]
mod tests;
mod usage;

pub use carry::*;
pub use export::*;
pub use git::*;
pub use handoff::*;
pub use merge::*;
pub use seed::*;
pub use session::*;
pub use subagent::*;
pub use usage::*;
