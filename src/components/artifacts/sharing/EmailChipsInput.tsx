import { useRef, useState } from "react";
import { X } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { isEmail, splitEmails } from "./shareKit";

/** A box of email addresses as chips: Enter, a comma, a space or leaving the box turns what was
 *  typed into chips; pasting a list adds them all; Backspace on an empty box takes the last one.
 *  An address that isn't one shows red with the reason under the box. */
export function EmailChipsInput({ emails, onChange, disabled, id }: { emails: string[]; onChange: (next: string[]) => void; disabled?: boolean; id?: string }) {
  const t = useTranslations().artifacts;
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const add = (raw: string) => {
    const found = splitEmails(raw).map((e) => e.toLowerCase());
    if (!found.length) return;
    onChange([...emails, ...found.filter((e, i) => !emails.includes(e) && found.indexOf(e) === i)]);
  };
  const commit = () => {
    if (!text.trim()) return;
    add(text);
    setText("");
  };
  const invalid = emails.filter((e) => !isEmail(e));

  return (
    <div>
      <div
        onClick={() => inputRef.current?.focus()}
        className={cn(
          "flex min-h-9 flex-wrap items-center gap-1 rounded-[6px] border bg-bg-0 px-1.5 py-1 focus-within:border-accent",
          invalid.length ? "border-red-400/70" : "border-bg-300",
          disabled && "opacity-60",
        )}
      >
        {emails.map((e) => {
          const bad = !isEmail(e);
          return (
            <span key={e} className={cn("inline-flex h-6 max-w-full items-center gap-1 rounded-[6px] pl-2 pr-0.5 text-[12.5px]", bad ? "bg-red-500/10 text-red-500 dark:text-red-400" : "bg-bg-200 text-text-100")}>
              <span className="truncate">{e}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={t.removeEmail.replace("{email}", e)}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onChange(emails.filter((x) => x !== e));
                }}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-text-400 hover:bg-bg-300 hover:text-text-100"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          );
        })}
        <input
          ref={inputRef}
          id={id}
          value={text}
          disabled={disabled}
          type="text"
          inputMode="email"
          autoComplete="off"
          spellCheck={false}
          placeholder={emails.length ? "" : t.emailsPlaceholder}
          aria-label={t.emailsLabel}
          aria-invalid={invalid.length > 0 || undefined}
          onChange={(e) => {
            const v = e.target.value;
            // A separator typed closes the address before it.
            if (/[,;\s]$/.test(v)) {
              add(v);
              setText("");
            } else setText(v);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Backspace" && !text && emails.length) {
              onChange(emails.slice(0, -1));
            }
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (!/[,;\s]/.test(pasted.trim())) return;
            e.preventDefault();
            add(text + pasted);
            setText("");
          }}
          onBlur={commit}
          className="h-6 min-w-[8rem] flex-1 bg-transparent px-1 text-[13px] text-text-100 outline-none placeholder:text-text-400"
        />
      </div>
      {invalid.length > 0 && <p className="mt-1 text-[12px] text-red-500 dark:text-red-400">{t.invalidEmail.replace("{email}", invalid[0])}</p>}
    </div>
  );
}
