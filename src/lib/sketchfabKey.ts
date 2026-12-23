import { getCurrentUserId } from "@/lib/auth";
import { invoke } from "@/lib/ipc";

// The user's Sketchfab API token, which downloading their models needs. Rust checks, keeps and uses
// it (src-tauri/src/video/sketchfab_key.rs): once typed, it never comes back to the interface.

/** The page of the account that shows the token. */
export const SKETCHFAB_TOKEN_URL = "https://sketchfab.com/settings/password";

export const sketchfabConnected = () => invoke<boolean>("video_sketchfab_connected", { userId: getCurrentUserId() });

/** Checks the token with Sketchfab and keeps it. */
export const connectSketchfab = (token: string) => invoke<void>("video_sketchfab_connect", { token, userId: getCurrentUserId() });

export const disconnectSketchfab = () => invoke<void>("video_sketchfab_disconnect", { userId: getCurrentUserId() });
