import { invoke } from "@/lib/ipc";
import { adoptLegacyAccountData } from "@/lib/accountScope";
import { initAppearance } from "@/lib/appearance";
import { getCurrentUserId, getToken } from "@/lib/auth";
import { moveConnectorSecrets } from "@/lib/connectorSecrets";
import { installErrorReports } from "@/lib/errorReports";
import { installFrontendLogging } from "@/lib/logs";
import { installMacKeyGuard } from "@/lib/macKeyGuard";
import { runMigrations } from "@/lib/migrations";
import { installNativeContextMenuGuard } from "@/lib/nativeContextMenu";
import { refreshNotificationPrefs } from "@/lib/notificationPrefs";
import { installPagePointer } from "@/lib/pagePointer";
import { hydrateProviderKeys } from "@/lib/settings";
import { startupStep } from "@/lib/startupSteps";
import { initTheme, restorePersistedTheme } from "@/lib/theme";

// What Nyxs Code (main.tsx) and Nyxs Video (videoApp.tsx) both do as they start. Each runs it on
// its own data: they are two processes that share the code.

/** Before anything is drawn: logs and error reports first, so they catch what comes after. */
export function installAppBasics(): void {
  installFrontendLogging();
  installErrorReports();
  initTheme();
  initAppearance();
  installNativeContextMenuGuard();
  if (/Mac/i.test(navigator.platform || navigator.userAgent)) {
    installMacKeyGuard();
    installPagePointer();
  }
}

/** The signed-in account's storage and keys, on their way. Neither ever fails: the app opens with
 *  what could be read. */
export interface AccountStart {
  /** Its storage is set up: what is kept per account can be read. */
  account: Promise<void>;
  /** The API keys are in memory. */
  keys: Promise<void>;
}

export function startAccount(): AccountStart {
  // The session token, read from the keychain once for everything below. It doesn't depend on
  // the migrations (none touches the session), so it's read alongside them.
  const token = getToken().catch(() => null);
  // 001 moves the API keys to the keychain the keys step reads, and 002 has always written the
  // settings before the account is set: both wait for them.
  const migrated = runMigrations().catch((err) => {
    console.error("The settings migrations failed", err);
  });
  const ready = Promise.all([token, migrated]);
  // The provider keys and the account's setup don't wait for each other.
  const account = ready.then(async () => {
    try {
      await invoke("nyxs_set_account", { account: getCurrentUserId() });
      await adoptLegacyAccountData();
      await moveConnectorSecrets();
      restorePersistedTheme();
    } catch (err) {
      console.error("Couldn't set up the account's own storage", err);
    }
  });
  const keys = ready
    .then(() => hydrateProviderKeys({ tokenRead: true }))
    .catch((err) => {
      console.error("Couldn't load the API keys from the keychain", err);
    });
  // Only noted for the log: nothing waits for the notes.
  void startupStep("session", token);
  void startupStep("migrations", migrated);
  return { account: startupStep("account", account), keys: startupStep("keys", keys) };
}

/** The account's notification settings, once its data is in place. Nothing drawn at start needs
 *  them before a notification goes out, so the window doesn't wait for them. */
export function loadNotificationPrefs(): Promise<void> {
  return refreshNotificationPrefs().catch((err) => {
    console.error("Couldn't load the notification settings", err);
  });
}
