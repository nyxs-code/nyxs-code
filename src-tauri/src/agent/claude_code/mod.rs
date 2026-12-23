//! Claude Code as a provider. Everything public is re-exported here, so `agent::<name>` keeps
//! working, including the hidden `__cmd__*` items `#[tauri::command]` generates for
//! `generate_handler!`.

mod args;
mod install;
mod probe;
pub(in crate::agent) mod remote;
mod runs;
mod sandbox;
mod setup_token;
mod sink;
mod stuck_watch;
mod task_output;

pub use install::*;
pub(crate) use install::{locate_claude, open_terminal};
pub use probe::*;
pub(crate) use probe::{claude_access_token, with_login_refresh_held};
pub use remote::*;
pub use runs::*;
pub use sandbox::*;
pub use setup_token::*;
pub(in crate::agent) use sink::as_json_or_str;
pub use stuck_watch::*;
pub use task_output::*;
