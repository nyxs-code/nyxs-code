import { Minus, Square, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTranslations } from "@/lib/i18n";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const appWindow = isTauri ? getCurrentWindow() : null;
/** macOS draws its own close/minimise/full-screen buttons over the title bar. */
const isMac =typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);

/** Minimize, maximize and close at the right end of a title bar, as Windows draws its own. None on
 *  macOS (its buttons are over the bar) and outside the app. Nyxs' bar and Nyxs Video's share it. */
export function WindowControls() {
  const t = useTranslations().titleBar;
  if (!appWindow || isMac) return null;
  return (
    <div className="flex items-center ml-2">
      <button
        type="button"
        aria-label={t.minimize}
        onClick={() => appWindow.minimize()}
        className="inline-flex items-center justify-center w-11 h-9 rounded-none text-text-300 hover:text-text-100 hover:bg-bg-200 transition-colors"
      >
        <Minus className="w-4 h-4" />
      </button>
      <button
        type="button"
        aria-label={t.maximize}
        onClick={() => appWindow.toggleMaximize()}
        className="inline-flex items-center justify-center w-11 h-9 rounded-none text-text-300 hover:text-text-100 hover:bg-bg-200 transition-colors"
      >
        <Square className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        aria-label={t.close}
        onClick={() => appWindow.close()}
        className="inline-flex items-center justify-center w-11 h-9 rounded-none text-text-300 hover:text-white hover:bg-red-600 transition-colors"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
