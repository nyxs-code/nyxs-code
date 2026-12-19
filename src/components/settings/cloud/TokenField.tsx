import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { paneButtonClass, paneFieldClass } from "../settingsControls";
import { cloudErrorText } from "./cloudText";
import { TokenRejected } from "@/lib/cloud/githubToken";

export const Failure = ({ children }: { children: ReactNode }) => <p role="alert" className="pb-3 text-[14px] leading-5 text-danger">{children}</p>;

/** Where the user pastes a token. `save` puts it where it goes. */
export function TokenField({ name, save, onDone }: { name: string; save: (token: string) => Promise<void>; onDone: () => void }) {
  const c = useTranslations().cloud;
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await save(draft.trim());
      onDone();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (draft.trim() && !busy) void submit();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onDone();
      }}
    >
      <div className="flex items-center gap-2 pb-3">
        <input
          autoFocus
          type="password"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={c.tokenPlaceholder}
          aria-label={`${name}: ${c.tokenPlaceholder}`}
          autoComplete="off"
          spellCheck={false}
          className={`${paneFieldClass} min-w-0 flex-1`}
        />
        <button type="button" className={paneButtonClass} onClick={onDone}>{c.cancel}</button>
        <button type="submit" className={paneButtonClass} disabled={busy || !draft.trim()}>
          {busy && <Loader2 className="size-3.5 animate-spin" />}
          {c.saveToCloud}
        </button>
      </div>
      {error !== null && <Failure>{error instanceof TokenRejected ? error.message : cloudErrorText(c, error)}</Failure>}
    </form>
  );
}
