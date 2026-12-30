mod agent;
mod app_kind;
mod autostart;
// WebView2's named profiles: Windows only, like its aes-gcm dependency.
#[cfg(windows)]
mod browser_profiles;
mod chosen_apps;
mod chunker;
mod claude_voice;
mod claude_voice_access;
mod claude_voice_live;
mod cli_sessions;
mod clipboard_permission;
mod cloud_device;
mod cloud_keys;
mod code_search;
mod computer;
mod connectors;
mod cookie_import;
mod cron;
mod data_export;
mod demos;
mod device;
mod error;
mod file_index;
mod first_copy;
mod fswatch;
mod git_refs;
mod headless;
mod headless_browser;
mod history_index;
mod host;
mod identifier;
mod keep_awake;
mod logs_export;
mod lsp;
mod main_priority;
mod mcp_cancel;
mod mcp_host;
mod mic_permission;
mod model_fetch;
mod mods;
mod music;
mod nav_guard;
mod other_app;
mod pending_tasks;
mod plans;
mod preview_cdp;
mod preview_devtools;
mod preview_frames;
mod preview_memory;
mod preview_page;
mod preview_passwords;
mod preview_profile;
mod preview_tools;
mod preview_webview;
mod project_paths;
mod pty;
mod quick_window;
mod rag;
mod remote;
mod room;
mod routines;
mod secrets;
#[cfg(test)]
mod security_config;
mod single_instance;
mod stall_watch;
mod start_window;
mod startup;
mod storage_usage;
mod system_memory;
mod test_data_dir;
mod tray;
mod turn_lease;
mod update_prep;
mod video;
mod video_window;
mod wake_timer;
mod walk;
mod webview_idle;
mod whatsapp;
mod window_front;
mod worktree;

#[cfg(windows)]
pub use agent::detach_helper_main;
pub use agent::{command_check_main, COMMAND_CHECK_FLAG};
pub use agent::{mcp_proxy_main, MCP_PROXY_FLAG};

/// Writes where the window is to disk now. Called right before an update installs: on Windows
/// the installer ends the app without the normal exit that would otherwise save it, and the
/// relaunched app would open on the primary monitor again.
#[tauri::command]
fn save_window_state(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_window_state::{AppHandleExt, StateFlags};
    app.save_window_state(StateFlags::all() - StateFlags::FULLSCREEN)
        .map_err(|e| e.to_string())
}

pub(crate) const MAIN_LABEL: &str = "main";

/// How long the normal exit (and its cleanup in `RunEvent::Exit`) gets before the process is
/// ended anyway.
const EXIT_GRACE: std::time::Duration = std::time::Duration::from_secs(8);

/// Closing the main window is closing the app. Tauri only exits once every window is gone, and the
/// quick-prompt window lives hidden for the rest of the session once built (`quick_window`), so on
/// its own the process stayed alive with no window at all. Ask for the normal exit, which runs the
/// cleanup below and saves the window state, and keep a watchdog in case something still holds the
/// process.
fn exit_after_main_closed(app: &tauri::AppHandle) {
    stall_watch::closing();
    std::thread::spawn(|| {
        std::thread::sleep(EXIT_GRACE);
        log::warn!("the app didn't exit {EXIT_GRACE:?} after its window closed; ending it");
        std::process::exit(0);
    });
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // First: a test run (NYXS_DATA_DIR) points every data folder at its own before anything
    // reads them.
    startup::process_started();
    test_data_dir::isolate();
    #[cfg(not(windows))]
    chosen_apps::note_first_start();
    let mut context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    // Before the builder: its plugins and the main window's WebView open their data folders.
    if app_kind::is_video() {
        first_copy::run(&context.config().identifier);
        video_window::configure(&mut context);
    } else {
        identifier::migrate_folders();
    }
    agent::allow_local_powershell_scripts();
    agent::warm_shell_env();
    let builder = single_instance::guard(tauri::Builder::default());
    // `nyxs://` links are Nyxs Code's.
    let builder = if app_kind::is_video() {
        builder
    } else {
        builder.plugin(tauri_plugin_deep_link::init())
    };
    builder
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // Where the window was, saved on exit. The main one isn't put back as it was: it opens
        // at its own size on the display it was last on (`start_window`). Without that display,
        // on a two-screen desk the relaunch after an update made the app jump screens by itself.
        // Full screen is left out: a launch must never come back stuck in it. The quick-prompt
        // window is left out too: it is built hidden at start-up and only shown by its
        // shortcut, and restoring its saved visibility popped it open on its own after updates.
        // A test run leaves the main window out as well: the restore shows and focuses it, which
        // would pull it back over the user's work (see `test_data_dir::move_window_off_screen`).
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        - tauri_plugin_window_state::StateFlags::FULLSCREEN,
                )
                .with_denylist(if test_data_dir::active() {
                    &[quick_window::QUICK_LABEL, MAIN_LABEL][..]
                } else {
                    &[quick_window::QUICK_LABEL][..]
                })
                .skip_initial_state(MAIN_LABEL)
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // A reload of the app hides the browser's websites as soon as it starts: the page-load
        // event below only comes once the new page's content loads, when the splash is already
        // up and the websites (drawn over everything) still showed on top of it.
        // It also keeps the main window on the app's own pages (see `nav_guard`).
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("nyxs-reload-guard")
                .on_navigation(|webview, url| {
                    if webview.label() != MAIN_LABEL {
                        return true;
                    }
                    let app_url = nav_guard::app_url(tauri::Manager::config(webview));
                    if !app_url
                        .as_ref()
                        .is_some_and(|app| nav_guard::main_may_open(url, app))
                    {
                        // macOS also asks about iframes (see `main_iframe_may_open`); those
                        // aren't a reload, so the websites stay where they are.
                        if nav_guard::main_iframe_may_open(url) {
                            return true;
                        }
                        log::warn!("blocked the main window from navigating to {url}");
                        return false;
                    }
                    let app = tauri::Manager::app_handle(webview).clone();
                    tauri::async_runtime::spawn(async move {
                        preview_webview::hide_all_for_reload(&app)
                    });
                    true
                })
                .build(),
        )
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::ThemeChanged(_) => {
                preview_webview::reapply_scheme(tauri::Manager::app_handle(window));
            }
            tauri::WindowEvent::Destroyed if window.label() == MAIN_LABEL => {
                exit_after_main_closed(tauri::Manager::app_handle(window));
            }
            _ => {}
        })
        .on_page_load(|webview, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Started {
                return;
            }
            if webview.label() == "main" {
                let app = tauri::Manager::app_handle(webview).clone();
                tauri::async_runtime::spawn(async move {
                    preview_webview::hide_all_for_reload(&app);
                    agent::drop_pending_requests();
                    agent::claude_code_detach_all();
                    agent::agent_cli_detach_all();
                    pty::term_detach_all();
                    // The editor's players went with the page.
                    if app_kind::is_video() {
                        video::player_mark_all_idle();
                    }
                });
            }
        })
        .register_asynchronous_uri_scheme_protocol("nyxspreview", |ctx, request, responder| {
            let webview = ctx.webview_label().to_string();
            tauri::async_runtime::spawn(async move {
                responder.respond(agent::proxy_preview(&webview, request).await);
            });
        })
        .invoke_handler(stall_watch::watched(tauri::generate_handler![
            save_window_state,
            agent::agent_read_file,
            agent::agent_read_file_range,
            agent::agent_read_text,
            agent::agent_edit_diff,
            agent::agent_path_exists,
            agent::agent_path_kinds,
            agent::agent_local_tool,
            agent::agent_file_mtime,
            agent::agent_file_stamps,
            agent::agent_write_file,
            plans::plan_write,
            model_fetch::model_fetch,
            model_fetch::model_fetch_cancel,
            pending_tasks::pending_tasks_list,
            pending_tasks::pending_tasks_add,
            pending_tasks::pending_tasks_set_status,
            room::room_list,
            room::room_add,
            room::room_mark_read,
            room::room_set_agreement,
            agent::agent_edit_file,
            agent::agent_multi_edit,
            agent::agent_delete_file,
            agent::nyxs_copy_managed_dir,
            agent::nyxs_remove_managed_dir,
            agent::agent_glob,
            agent::agent_grep,
            agent::agent_search_note,
            agent::agent_run,
            agent::agent_command_permit,
            agent::agent_command_denied,
            agent::agent_command_check_line,
            agent::agent_run_cancel,
            agent::agent_run_to_background,
            agent::agent_git,
            agent::agent_git_patch,
            agent::agent_git_list,
            git_refs::git_refs_stamp,
            git_refs::git_operation_in_progress,
            git_refs::git_default_base,
            git_refs::git_remote_urls,
            git_refs::git_folder_branches,
            agent::agent_new_files,
            agent::agent_new_file_text,
            agent::agent_new_lines,
            agent::agent_exec,
            agent::agent_run_background,
            agent::agent_bg_output,
            agent::agent_bg_kill,
            agent::agent_shell_info,
            agent::agent_bg_list,
            agent::agent_bg_clear,
            agent::agent_wait_for_server,
            agent::agent_open_external,
            agent::agent_open_path,
            agent::agent_reveal_path,
            agent::agent_editors,
            agent::agent_open_in_editor,
            agent::agent_fetch_html,
            agent::web_page_text,
            agent::web_search_results,
            agent::web_caption_cues,
            agent::agent_set_preview_root,
            agent::agent_preview_config_read,
            agent::agent_preview_config_write,
            agent::agent_preview_sites,
            agent::agent_forget_preview_sites,
            agent::preview_mockup_put,
            agent::preview_mockup_save,
            preview_webview::preview_open,
            preview_webview::preview_warm,
            preview_webview::preview_set_bounds,
            preview_webview::preview_hide,
            preview_webview::preview_set_holes,
            preview_webview::preview_set_dim,
            preview_webview::preview_set_theme,
            preview_webview::preview_claim,
            preview_webview::preview_reload,
            preview_webview::preview_history,
            preview_webview::preview_close,
            preview_webview::preview_clear_data,
            cookie_import::browser_cookie_sources,
            cookie_import::browser_cookie_sites,
            cookie_import::browser_cookie_import,
            preview_webview::preview_capture,
            preview_webview::preview_capture_png,
            preview_webview::preview_capture_jpeg,
            preview_webview::preview_agent_status,
            preview_webview::preview_pick,
            preview_webview::preview_agent_run,
            preview_devtools::preview_local_devtools,
            headless_browser::headless_browser_open,
            headless_browser::headless_browser_shot,
            headless_browser::headless_browser_close,
            preview_passwords::preview_passwords,
            keep_awake::keep_awake_set,
            keep_awake::keep_awake_get,
            keep_awake::keep_awake_working,
            webview_idle::webview_idle_working,
            preview_webview::default_browser_name,
            agent::agent_set_path_scope,
            agent::agent_add_path_scope,
            agent::agent_remove_path_scope,
            agent::agent_allow_ui_path,
            agent::agent_list_dir,
            fswatch::fs_watch_start,
            fswatch::fs_watch_stop,
            agent::path_is_dir,
            agent::agent_list_files,
            file_index::file_index_search,
            agent::agent_list_skills,
            agent::agent_read_memory,
            agent::agent_read_claude_memory,
            agent::nyxs_memory_save,
            agent::nyxs_memory_forget,
            agent::nyxs_memory_recall,
            agent::nyxs_memory_changes,
            agent::nyxs_memory_undo,
            agent::nyxs_memory_review,
            agent::nyxs_read_text,
            agent::nyxs_read_texts,
            agent::nyxs_markdown_files,
            agent::agent_folder_instructions,
            agent::nyxs_plugin_files,
            agent::nyxs_plugin_skills,
            mods::mods_fs_stat,
            agent::agent_fh_backup,
            agent::agent_shadow_snapshot,
            agent::agent_shadow_changed,
            agent::agent_shadow_restore,
            agent::agent_shadow_compare,
            agent::agent_fh_origin_changed,
            agent::agent_fh_snapshot,
            agent::agent_fh_restore,
            agent::agent_fh_hash,
            agent::agent_fh_rewind_counts,
            agent::nyxs_shrink_image,
            agent::agent_review_read,
            agent::agent_review_write,
            agent::agent_review_save,
            agent::agent_review_load,
            agent::agent_read_pdf,
            agent::agent_read_pdf_text,
            agent::agent_read_image,
            agent::agent_read_upload,
            agent::agent_read_model,
            agent::agent_prepare_video,
            computer::computer_screenshot,
            computer::computer_act,
            computer::computer_windows,
            computer::computer_focus,
            computer::computer_window_state,
            computer::computer_window_shot,
            computer::computer_act_in_window,
            computer::computer_element,
            computer::computer_set_label,
            computer::computer_release,
            computer::computer_teach_step,
            computer::computer_teach_cancel,
            computer::permissions::computer_permissions,
            computer::permissions::computer_request_permission,
            agent::agent_read_video,
            agent::agent_read_media_bytes,
            agent::agent_cli_project_config,
            agent::agent_write_pdf,
            agent::agent_html_to_pdf,
            agent::nyxs_set_account,
            agent::nyxs_adopt_account_data,
            agent::nyxs_load_chats,
            agent::nyxs_load_chat_index,
            agent::nyxs_save_chat_index,
            agent::nyxs_load_chat,
            agent::nyxs_save_chat,
            agent::nyxs_delete_chat,
            agent::cloud_copies_list,
            agent::cloud_copies_read,
            agent::cloud_copies_write,
            agent::cloud_copies_remove,
            agent::nyxs_session_append,
            agent::nyxs_session_write_transcript,
            agent::nyxs_session_write_tail,
            turn_lease::session_turn_hold,
            turn_lease::session_turn_release,
            turn_lease::session_turns_forget,
            agent::nyxs_session_write_meta,
            agent::nyxs_session_save_meta,
            agent::nyxs_session_read,
            agent::nyxs_session_read_meta,
            agent::nyxs_session_read_tail,
            agent::nyxs_session_read_before,
            agent::nyxs_session_delete,
            agent::nyxs_session_restore,
            agent::nyxs_session_moved,
            agent::nyxs_list_deleted_sessions,
            agent::nyxs_session_read_cleared,
            agent::nyxs_session_write_cleared,
            agent::nyxs_list_sessions,
            agent::nyxs_list_scratch_sessions,
            agent::nyxs_scratch_new,
            agent::nyxs_scratch_keep,
            agent::nyxs_sessions_usage,
            agent::nyxs_search_sessions,
            agent::nyxs_cleanup_old_sessions,
            agent::nyxs_project_hubs_list,
            agent::nyxs_project_hubs_contents,
            agent::nyxs_project_hubs_save,
            agent::nyxs_project_hubs_delete,
            agent::nyxs_project_hub_memory_read,
            agent::nyxs_project_hub_memory_write,
            agent::nyxs_project_hub_memory_files,
            agent::nyxs_project_hub_memory_file_read,
            agent::nyxs_project_hub_memory_file_write,
            agent::nyxs_project_hub_memory_file_delete,
            agent::nyxs_project_hub_dir,
            agent::nyxs_project_hub_files,
            agent::nyxs_project_hub_add_files,
            agent::nyxs_project_hub_remove_file,
            agent::nyxs_artifacts_list,
            agent::nyxs_artifact_save_meta,
            agent::nyxs_artifact_write,
            agent::nyxs_artifact_read,
            agent::nyxs_artifact_versions,
            agent::nyxs_artifact_delete,
            agent::nyxs_artifact_duplicate,
            agent::nyxs_artifact_save_thumb,
            agent::nyxs_artifact_export,
            agent::nyxs_artifact_folders_read,
            agent::nyxs_artifact_folders_write,
            agent::nyxs_artifact_design_read,
            agent::nyxs_artifact_design_write,
            agent::nyxs_artifact_board_read,
            agent::nyxs_artifact_board_write,
            agent::nyxs_artifact_asset_write,
            agent::nyxs_artifact_asset_read,
            agent::nyxs_artifact_board_delete,
            agent::nyxs_artifact_save_bytes,
            agent::nyxs_generated_image_save,
            agent::nyxs_chat_image_bytes,
            agent::nyxs_artifact_save_zip,
            agent::nyxs_design_fetch_resource,
            agent::nyxs_home_dir,
            agent::nyxs_read_settings,
            agent::nyxs_write_settings,
            agent::nyxs_secret_get,
            agent::nyxs_secret_get_many,
            agent::nyxs_secret_set,
            agent::nyxs_secret_delete,
            agent::nyxs_save_attachment,
            agent::nyxs_notify,
            agent::nyxs_notify_clear,
            agent::nyxs_notify_setting,
            agent::nyxs_open_notify_settings,
            agent::nyxs_set_badge,
            agent::oauth_reserve,
            agent::oauth_wait,
            agent::oauth_cancel,
            agent::claude_code_status,
            agent::claude_code_initialize,
            agent::claude_code_list_models,
            agent::claude_code_update,
            agent::claude_code_setup_token,
            agent::claude_code_setup_token_cancel,
            agent::claude_code_remote_status,
            agent::claude_code_remote_install,
            agent::claude_code_remote_update,
            agent::claude_code_remote_login_start,
            agent::claude_code_remote_login_wait,
            agent::claude_code_remote_login_code,
            agent::claude_code_remote_login_cancel,
            agent::codex_chatgpt_signed_in,
            agent::codex_cloud_status,
            agent::codex_cloud_login_start,
            agent::codex_cloud_login_wait,
            agent::codex_cloud_login_cancel,
            agent::codex_cloud_logout,
            agent::claude_code_keep_login_fresh,
            agent::claude_code_runs,
            agent::claude_code_attach,
            agent::claude_code_usage,
            agent::claude_code_default_effort,
            agent::claude_code_context_baseline,
            agent::claude_code_open_terminal,
            agent::claude_code_sandbox_status,
            agent::claude_code_sandbox_install,
            agent::claude_code_start,
            agent::claude_code_send,
            agent::claude_code_stuck_prepare,
            agent::claude_code_stuck_watch,
            agent::claude_code_stuck_forget,
            agent::claude_code_close_input,
            agent::claude_code_kill,
            agent::claude_code_task_output,
            agent::agent_cli_status,
            agent::agent_cli_models,
            agent::agent_cli_update,
            agent::agent_cli_open_terminal,
            agent::agent_cli_start,
            agent::agent_cli_send,
            agent::agent_cli_close_input,
            agent::agent_cli_kill,
            agent::agent_cli_register_mcp,
            agent::agent_cli_runs,
            agent::agent_cli_attach,
            agent::agent_cli_antigravity_permissions,
            agent::agent_cli_usage,
            agent::cli_accounts_list,
            agent::cli_accounts_activate,
            agent::cli_accounts_forget,
            agent::cli_accounts_add_start,
            agent::cli_accounts_add_poll,
            agent::cli_accounts_add_cancel,
            agent::cli_install,
            agent::cli_install_cancel,
            agent::agent_port_listeners,
            agent::agent_stop_port,
            agent::agent_free_port,
            agent::mcp_bridge_start,
            agent::hosted_mcp_reply,
            device::device_info,
            device::device_name,
            cloud_device::cloud_device_key,
            cloud_device::cloud_device_renew_key,
            cloud_device::cloud_device_open,
            cloud_keys::cloud_key_here,
            cloud_keys::cloud_key_send,
            cloud_keys::cloud_key_take,
            cloud_keys::cloud_key_keep_claude,
            cloud_keys::cloud_key_forget_claude,
            pty::term_open,
            pty::term_attach,
            pty::term_detach,
            pty::term_write,
            pty::term_resize,
            pty::term_close,
            pty::term_busy,
            demos::demo_start,
            demos::demo_stop,
            demos::demo_frame,
            demos::demo_discard,
            rag::rag_pass_start,
            rag::rag_pass_embed,
            rag::rag_pass_finish,
            rag::rag_stats,
            rag::rag_search,
            rag::rag_query_vector,
            code_search::rag_keywords_sync,
            code_search::rag_code_search,
            history_index::rag_history_search,
            history_index::rag_history_search_all,
            lsp::lsp_ensure_server,
            lsp::lsp_dispose_workspace,
            lsp::lsp_did_open,
            lsp::lsp_did_change,
            lsp::lsp_diagnostics_wait,
            lsp::lsp_hover,
            lsp::lsp_definition,
            lsp::lsp_references,
            lsp::lsp_document_symbols,
            lsp::lsp_provision,
            worktree::worktree_create,
            worktree::worktree_remove,
            worktree::session_worktree_create,
            worktree::session_worktree_path,
            worktree::session_worktree_fork,
            worktree::session_worktree_remove,
            worktree::session_worktrees_measure,
            logs_export::nyxs_export_logs,
            data_export::nyxs_export_data,
            cli_sessions::claude_cli_sessions,
            cli_sessions::claude_cli_session_read,
            logs_export::nyxs_log_frontend,
            worktree::worktree_list,
            worktree::worktree_export_patch,
            worktree::worktree_check_patch,
            worktree::worktree_apply_patch,
            worktree::worktree_supported,
            worktree::cloud_repo_start,
            worktree::cloud_repo_has_branch,
            worktree::cloud_repo_unsent_secrets,
            worktree::cloud_repo_carry,
            worktree::cloud_repo_uncarry,
            worktree::cloud_repo_bring,
            worktree::cloud_repo_unbring,
            worktree::cloud_repo_clone,
            quick_window::quick_prewarm,
            quick_window::quick_hide,
            quick_window::quick_submit,
            #[cfg(desktop)]
            quick_window::quick_shortcut_set,
            tray::tray_set,
            storage_usage::storage_usage,
            autostart::autostart_get,
            autostart::autostart_set,
            routines::routines_take,
            routines::routines_started,
            routines::routines_answer,
            routines::routines_save,
            routines::reminders_watch,
            routines::reminder_claim,
            system_memory::system_memory_load,
            mcp_host::mcp_stdio_start,
            mcp_host::mcp_stdio_request,
            mcp_cancel::mcp_cancel,
            mcp_host::mcp_stdio_stop,
            mcp_host::mcp_stdio_set_idle,
            connectors::mcp_http_connect,
            connectors::mcp_http_request,
            connectors::connector_sign_in_start,
            connectors::connector_sign_in_finish,
            connectors::connector_sign_in_cancel,
            connectors::connector_signed_in,
            connectors::connector_adopt_token,
            connectors::connector_save_private,
            connectors::connector_forget,
            connectors::connector_save_client_secret,
            connectors::connector_has_client_secret,
            connectors::connector_github,
            connectors::youtube_connected,
            connectors::youtube_can_read,
            connectors::youtube_connect,
            connectors::youtube_channel,
            connectors::youtube_ready,
            connectors::youtube_read,
            connectors::youtube_disconnect,
            headless::nyxs_headless_args,
            headless::nyxs_headless_write,
            headless::nyxs_headless_exit,
            headless::nyxs_headless_save_session,
            host::nyxs_host_read,
            host::nyxs_host_write,
            host::nyxs_host_exit,
            host::nyxs_host_journals,
            host::nyxs_host_journal_read,
            host::nyxs_host_journal_append,
            host::nyxs_host_journal_replace,
            host::nyxs_host_secrets,
            host::nyxs_host_project_dir,
            host::nyxs_host_clone_dir,
            host::nyxs_host_clone_done,
            host::nyxs_host_keep_image,
            host::nyxs_host_keep_file,
            host::nyxs_host_file,
            host::nyxs_host_forget_files,
            worktree::nyxs_host_handoff,
            worktree::nyxs_host_seed_worktree,
            remote::askpass::ssh_askpass_answer,
            remote::node::remote_project_check,
            remote::node::remote_node_install_command,
            remote::commands::remote_config_hosts,
            remote::commands::remote_wsl_distros,
            remote::commands::remote_command_host_save,
            remote::commands::remote_command_host_remove,
            remote::commands::remote_command_hosts,
            remote::commands::remote_connect,
            remote::commands::remote_disconnect,
            remote::commands::remote_user_acted,
            remote::commands::remote_cloud_status,
            remote::commands::remote_cloud_look,
            remote::commands::remote_forward,
            remote::commands::remote_home,
            remote::commands::remote_list_folders,
            remote::commands::remote_create_folder,
            music::music_scan_folder,
            music::music_allow_track,
            music::music_track_cover,
            music::music_page_run,
            claude_voice::claude_voice_open,
            claude_voice::claude_voice_send,
            claude_voice::claude_voice_close,
            claude_voice_access::claude_voice_access,
            claude_voice_access::claude_voice_enable,
            claude_voice_live::claude_voice_live_run,
            claude_voice_live::claude_voice_live_allow_mic,
            mic_permission::mic_permission_forget,
            mic_permission::mic_blocked_by_system,
            mic_permission::mic_open_system_settings,
            mic_permission::camera_permission_forget,
            mic_permission::camera_blocked_by_system,
            mic_permission::camera_open_system_settings,
            music::music_system_state,
            music::music_system_cover,
            music::music_system_control,
            whatsapp::whatsapp_call,
            whatsapp::whatsapp_stop,
            whatsapp::whatsapp_forget,
            video::video_check_env,
            video::video_runtime_status,
            video::video_runtime_install,
            video::video_list_projects,
            video::video_delete_project,
            video::video_storage_usage,
            video::video_free_space,
            video::video_export_move,
            video::video_rename_project,
            video::video_duplicate_project,
            video::video_reveal_project,
            video::video_create_project,
            video::video_install,
            video::video_player_start,
            video::video_player_stop,
            video::video_player_kill,
            video::video_playing,
            video::video_scene_preview,
            video::video_scene_preview_stop,
            video::video_check_scene,
            video::video_read_timeline,
            video::video_write_timeline,
            video::video_marks_picture,
            video::video_import_media,
            video::video_list_media,
            video::video_thumbnails,
            video::video_transition_page,
            video::video_transition_categories,
            video::video_transitions_installed,
            video::video_transition_install,
            video::video_pictures,
            video::video_frames,
            video::video_prepare_sounds,
            video::video_voice_cleaner_mb,
            video::video_measure_sound,
            video::video_cutout_prepare,
            video::video_cutout_try,
            video::video_cutouts,
            video::video_beats,
            video::video_unreadable_sounds,
            video::video_beat_finder_mb,
            video::video_sound_level,
            video::video_record_start,
            video::video_record_write,
            video::video_record_note,
            video::video_record_finish,
            video::video_record_discard,
            video::video_recordings_left,
            video::video_waveform,
            video::video_render,
            video::video_render_cancel,
            video::video_still,
            video::video_open_output,
            video::video_create_from_media,
            video::video_history_open,
            video::video_history_append,
            video::video_version_save,
            video::video_versions,
            video::video_version_document,
            video::video_version_compare,
            video::video_version_restore,
            video::video_version_files,
            video::video_version_name,
            video::video_version_delete,
            video::video_templates,
            video::video_template_timeline,
            video::video_template_needs,
            video::video_template_save,
            video::video_template_rename,
            video::video_template_delete,
            video::video_template_create,
            video::video_look_at_files,
            video::video_adopt_project,
            video::video_detect_silences,
            video::video_reframe_detect,
            video::video_extract_audio,
            video::video_shots,
            video::video_looked,
            video::video_look,
            video::video_find_pictures,
            video::video_read_subtitles,
            video::video_write_subtitles,
            video::video_read_transcript,
            video::video_write_transcript,
            video::video_take_audio,
            video::video_asset_length,
            video::video_asset_frame,
            video::video_contact_sheet,
            video::video_check,
            video::video_proxy,
            video::video_record,
            video::video_music,
            video::video_sfx,
            video::video_foley,
            video::video_footsteps,
            video::video_sound_library,
            video::video_asset_library,
            video::video_loudness,
            video::video_voice,
            video::video_voice_recall,
            video::video_voice_list,
            video::video_voice_mark,
            video::video_voice_library,
            video::video_voice_add,
            video::video_voice_connected,
            video::video_voice_connect,
            video::video_voice_disconnect,
            video::video_sketchfab_connected,
            video::video_sketchfab_connect,
            video::video_sketchfab_disconnect,
            video::video_tool_cancel,
            video::video_export_standalone,
            video::video_convert_to_light,
            video::video_stage_file,
            video::video_light_copies,
            video::video_channel_read,
            video::video_channel_write,
            video::video_channel_forget_youtube,
            video::video_publish_list,
            video::video_publish_save,
            video::video_publish_delete,
            video::video_publish_check,
            video::video_publish_exports,
            video::video_publish_frame,
            video::video_publish_upload,
            video::video_publish_cancel,
            update_prep::nyxs_prepare_update,
            update_prep::nyxs_update_install_failed,
            startup::nyxs_startup_marks,
            window_front::window_in_front,
            stall_watch::nyxs_load_now,
            stall_watch::nyxs_native_blocks,
            stall_watch::nyxs_take_faults,
            stall_watch::trail::nyxs_trail,
            other_app::open_other_app,
            chosen_apps::other_app_added,
            chosen_apps::add_other_app,
            chosen_apps::apps_to_choose,
            chosen_apps::choose_apps,
            other_app::app_take_open,
            other_app::app_working_set,
            other_app::other_app_state,
            other_app::other_app_quit,
        ]))
        .setup(|app| {
            test_data_dir::check_identifier(&app.config().identifier);
            main_priority::raise();
            test_data_dir::move_window_off_screen(app.handle(), MAIN_LABEL);
            start_window::open(app.handle());
            // Development logs to the terminal too; a release keeps a small rotating log file
            // (2 MB × 4), which Diagnostics › Save logs zips for support.
            {
                use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
                let log = tauri_plugin_log::Builder::default().level(log::LevelFilter::Info);
                let log = if cfg!(debug_assertions) {
                    log
                } else {
                    log.clear_targets()
                        .target(Target::new(TargetKind::LogDir { file_name: None }))
                        .max_file_size(2_000_000)
                        .rotation_strategy(RotationStrategy::KeepSome(4))
                };
                app.handle().plugin(log.build())?;
            }
            identifier::log_migration();
            first_copy::log_copy();

            lsp::init_paths(app.handle());
            remote::init(app.handle());
            agent::init_path_roots(app.handle());
            if headless::is_headless() {
                other_app::note_headless_run();
                headless::watch(app.handle());
                if let Some(w) = tauri::Manager::get_webview_window(app, "main") {
                    // A host's window stays open in its display, which nobody sees: the engine slows
                    // a hidden page's timers down to one a second, and the text would come in jerks.
                    if !(host::active() && cfg!(target_os = "linux")) {
                        let _ = w.hide();
                    }
                }
                return Ok(());
            }
            clipboard_permission::allow_clipboard_read(app.handle());
            other_app::listen(app.handle());
            if app_kind::is_video() {
                video_window::dress(app.handle());
                #[cfg(debug_assertions)]
                other_app::close_when_rebuilt(app.handle());
            } else {
                // Not Nyxs Video's page: out of sight it may be recording or reading out a voice.
                webview_idle::watch_main(app.handle());
                // A test run (NYXS_DATA_DIR) leaves the desktop's shortcuts alone. The quick
                // window is built once the main one is drawn (`quick_prewarm`).
                #[cfg(desktop)]
                if !test_data_dir::active() {
                    quick_window::register_shortcut(app.handle());
                }
                routines::start(app.handle().clone());
            }
            // In both: what YouTube gave may only be kept for a time, also if Nyxs Video, where it
            // was asked for, isn't opened again.
            video::sweep_channel_data();
            stall_watch::start(app.handle());
            // Asks the other app over the network of this computer: not on the way to the window.
            std::thread::spawn(other_app::reopen_after_update);
            startup::setup_done();
            Ok(())
        })
        .build(context)
        .expect("error while running tauri application")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => {
                stall_watch::closing();
                single_instance::release(app);
                other_app::stop_listening();
                update_prep::shutdown_children();
                logs_export::finish_writing();
            }
            // macOS doesn't start a second copy when the app is opened again from Finder or the
            // Dock: it tells the running one, whose window may be hidden in the menu bar.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } if !headless::is_headless() => tray::show_main(app),
            _ => {}
        });
}
