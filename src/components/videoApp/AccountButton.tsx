import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { ChangelogModal } from "@/components/ChangelogModal";
import { FeedbackModal } from "@/components/FeedbackModal";
import { UserAvatar } from "@/components/settings/UserAvatar";
import { AccountMenu } from "@/components/sidebar/AccountMenu";
import { AUTH_CHANGED_EVENT, getSession, signOut, type AuthUser } from "@/lib/auth";
import { setLanguage, useLanguageSetting, useTranslations } from "@/lib/i18n";
import { isLangCode } from "@/lib/i18nLocales";
import { isShortcut } from "@/lib/keyBindings";
import { finishBeforeClose } from "@/lib/beforeClose";
import { openOtherApp, thisAppName } from "@/lib/otherApp";
import { reloadApp } from "@/lib/reloadCause";
import { updateSettingsForSource } from "@/lib/settingsRuntime";
import { cn } from "@/lib/utils";

/** The signed-in account, and again whenever it changes. */
function useAccount(): AuthUser | null {
  const [user, setUser] = useState<AuthUser | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void getSession().then((u) => alive && setUser(u), () => undefined);
    load();
    window.addEventListener(AUTH_CHANGED_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(AUTH_CHANGED_EVENT, load);
    };
  }, []);
  return user;
}

/**
 * The account at the right of Nyxs Video's title bar, before the window's buttons: its picture and
 * name, opening the same account menu as Nyxs' sidebar (Settings, Usage, Language, Help, feedback,
 * Open Nyxs Code, Sign out). Ctrl+, opens Settings from anywhere in the window.
 */
export function AccountButton({ onOpenSettings }: { onOpenSettings: (section?: "uso") => void }) {
  const t = useTranslations().sidebar;
  const user = useAccount();
  const language = useLanguageSetting() ?? "en-US";
  const [open, setOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const openSettings = useRef(onOpenSettings);
  useEffect(() => {
    openSettings.current = onOpenSettings;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut("openSettings", e)) return;
      e.preventDefault();
      setOpen(false);
      openSettings.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const selectLanguage = (code: string) => {
    if (!isLangCode(code)) return;
    void setLanguage(code);
    void updateSettingsForSource("user", { language: code }).catch(() => undefined);
    setOpen(false);
  };

  // Only here: Nyxs Code has its own session. The page starts over on its sign-in screen.
  const leaveAccount = async () => {
    await finishBeforeClose();
    await signOut();
    reloadApp("signed out");
  };

  return (
    <div ref={ref} className="relative mr-1 shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn("flex h-7 max-w-[240px] items-center gap-2 rounded-[5px] px-1.5 text-text-100 transition-colors", open ? "bg-bg-200" : "hover:bg-bg-200")}
      >
        <UserAvatar user={user} fallback="NV" className="h-5 w-5 text-[9px] font-bold" />
        <span className="min-w-0 truncate text-[13px] leading-5">{user ? user.name || user.email : thisAppName()}</span>
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 text-text-400 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <AccountMenu
          side="titlebar"
          email={user?.email ?? t.accountEmail}
          language={language}
          onSelectLanguage={selectLanguage}
          close={() => setOpen(false)}
          onOpenSettings={() => onOpenSettings()}
          onOpenUsage={() => onOpenSettings("uso")}
          onOpenChangelog={() => setChangelogOpen(true)}
          onSendFeedback={() => setFeedbackOpen(true)}
          onOpenNyxsCode={() => void openOtherApp().catch((e) => console.warn("couldn't open Nyxs Code", e))}
          onSignOut={() => void leaveAccount()}
        />
      )}
      <ChangelogModal open={changelogOpen} onClose={() => setChangelogOpen(false)} />
      <FeedbackModal open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
    </div>
  );
}
