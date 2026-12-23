import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, Check } from "lucide-react";
import { TitleBar } from "@/components/TitleBar";
import { knownSignedInUser } from "@/lib/auth";
import { localizedError, setLanguage, useTranslations } from "@/lib/i18n";
import { invoke } from "@/lib/ipc";
import { languageChosen, systemLanguage } from "@/lib/onboarding";
import { cn } from "@/lib/utils";

type Choice = "code" | "video" | "both";

/** Before the sign-in, on macOS and Linux: the first time either app opens on a computer it asks
 *  which ones to use, as Windows' installer does. Rust knows whether it's time
 *  (`src-tauri/src/chosen_apps.rs`); with an account signed in it isn't even asked. */
export function AppsGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"checking" | "ask" | "done">(() => (knownSignedInUser() ? "done" : "checking"));

  useEffect(() => {
    if (state !== "checking") return;
    let alive = true;
    void (async () => {
      const ask = (await invoke<boolean | null>("apps_to_choose").catch(() => false)) === true;
      // The first screens speak the system's language: nobody has picked one yet.
      const lang = languageChosen() ? null : systemLanguage();
      if (lang) await setLanguage(lang).catch(() => undefined);
      if (alive) setState(ask ? "ask" : "done");
    })();
    return () => {
      alive = false;
    };
  }, [state]);

  if (state === "checking") return null;
  if (state === "ask") return <ChooseApps onDone={() => setState("done")} />;
  return <>{children}</>;
}

function ChooseApps({ onDone }: { onDone: () => void }) {
  const t = useTranslations();
  const tc = t.chooseApps;
  const [code, setCode] = useState(true);
  const [video, setVideo] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choice: Choice | null = code && video ? "both" : code ? "code" : video ? "video" : null;

  const go = async () => {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      // False when the other app was the one chosen: it opens and this window closes by itself.
      if (await invoke<boolean>("choose_apps", { choice })) onDone();
    } catch (e) {
      setError(localizedError(e) || String(e));
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-bg-0 text-text-100">
      <TitleBar minimal />
      <div data-tauri-drag-region className="flex min-h-0 flex-1 select-none flex-col overflow-y-auto">
        <div className="m-auto w-full max-w-[640px] px-10 py-10 text-center">
          <h1 className="font-serif text-[32px] font-light leading-[1.15] tracking-[-0.3px]">{tc.title}</h1>
          <p className="mt-2.5 text-[14px] leading-relaxed text-text-300">{tc.subtitle}</p>
          <div role="group" aria-label={tc.title} className="mt-7 grid grid-cols-2 gap-3">
            <AppCard name="Nyxs Code" desc={tc.code} logo="/logo.png" on={code} onToggle={() => setCode((v) => !v)} disabled={busy} />
            <AppCard name="Nyxs Video" desc={tc.video} logo="/nyxs-video.png" on={video} onToggle={() => setVideo((v) => !v)} disabled={busy} />
          </div>
          <p aria-live="polite" className={cn("mb-[18px] mt-4 min-h-[18px] text-[12px] leading-[18px]", error ? "text-danger" : "text-text-400")}>
            {error ?? (choice === "both" ? "" : choice ? tc.later : tc.none)}
          </p>
          <button
            type="button"
            onClick={() => void go()}
            disabled={!choice || busy}
            className="inline-flex h-9 items-center gap-1.5 rounded-[6px] bg-text-100 px-4 text-[13px] font-medium text-bg-0 transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {t.onboarding.next}
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}

function AppCard({ name, desc, logo, on, onToggle, disabled }: { name: string; desc: string; logo: string; on: boolean; onToggle: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={`${name}. ${desc}`}
      onClick={onToggle}
      disabled={disabled}
      className={cn(
        "relative flex flex-col items-center rounded-[8px] border bg-bg-100 px-[18px] pb-5 pt-[26px] transition-colors",
        on ? "border-accent shadow-[inset_0_0_0_1px_var(--accent)]" : "border-bg-300 hover:border-text-500",
      )}
    >
      <span
        className={cn("absolute right-3 top-3 flex h-4 w-4 items-center justify-center rounded-[4px] border-[1.5px]", on ? "border-accent bg-accent text-white" : "border-bg-300")}
        aria-hidden
      >
        {on && <Check className="h-[11px] w-[11px]" strokeWidth={3.5} />}
      </span>
      <img src={logo} alt="" className="mb-3.5 h-16 w-16" draggable={false} />
      <span className="text-[14px] font-medium leading-5 text-text-100">{name}</span>
      <span className="mt-[3px] text-[12px] leading-[1.45] text-text-400">{desc}</span>
    </button>
  );
}
