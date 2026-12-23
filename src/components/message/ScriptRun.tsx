import { useMemo } from "react";
import { Wrench } from "lucide-react";
import { CODE_TEXT_SM } from "@/lib/appearance";
import type { ScriptCalls, ScriptDetail } from "@/lib/codemode/scriptDetail";
import { tokenize } from "@/lib/highlight";
import { useTranslations } from "@/lib/i18n";
import { parseMcpToolName } from "@/lib/mcp";
import { cn } from "@/lib/utils";
import { TOOL_ICONS, toolTone } from "./toolFormat";

const CODE = `max-h-72 overflow-y-auto font-mono ${CODE_TEXT_SM} leading-[1.667] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-[4px] focus-visible:outline-2 focus-visible:outline-accent`;
const CAPTION = "mt-2.5 mb-[3px] first:mt-0 text-[11.5px] text-text-400";

function CallsRow({ call }: { call: ScriptCalls }) {
  const t = useTranslations().message;
  const Icon = TOOL_ICONS[call.name] ?? Wrench;
  return (
    <li className="flex min-w-0 items-center gap-2 py-px">
      <Icon className={cn("size-3.5 shrink-0", toolTone(call.name))} />
      <span className="truncate text-[12.5px] font-medium text-text-300">{parseMcpToolName(call.name)?.tool ?? call.name}</span>
      <span className="shrink-0 text-[11.5px] text-text-400 tabular-nums">{call.count === 1 ? t.scriptTimesOne : t.scriptTimes.replace("{n}", String(call.count))}</span>
      {call.failed > 0 && <span className="shrink-0 text-[11.5px] text-warning tabular-nums">· {t.scriptFailedCalls.replace("{n}", String(call.failed))}</span>}
    </li>
  );
}

/** What a script's row opens to: the script, the calls it made to each tool and all the model read
 *  of them. */
export function ScriptRun({ script, output, truncated }: { script: ScriptDetail; output?: string; truncated: boolean }) {
  const t = useTranslations().message;
  const tUi = useTranslations().chatUi;
  const tokens = useMemo(() => tokenize(script.code, "ts"), [script.code]);
  return (
    <div className="mt-1.5 mb-2 ml-[7px] border-l border-bg-300 pl-3">
      <p className={CAPTION}>{t.scriptCode}</p>
      <pre tabIndex={0} aria-label={t.scriptCode} className={CODE} style={{ color: "var(--code-plain)" }}>
        {tokens.map((k, i) => (
          <span key={i} className={k.cls || undefined}>
            {k.text}
          </span>
        ))}
      </pre>
      {!!script.calls?.length && (
        <>
          <p className={CAPTION}>{t.scriptCallsTitle}</p>
          <ul>
            {script.calls.map((c) => (
              <CallsRow key={c.name} call={c} />
            ))}
          </ul>
        </>
      )}
      {output && (
        <>
          <p className={CAPTION}>{t.scriptResult}</p>
          <pre tabIndex={0} aria-label={t.scriptResult} className={CODE} style={{ color: "var(--code-plain)" }}>
            {output}
          </pre>
          {truncated && <p className="mt-1 text-[11px] italic text-text-400">{tUi.outputTruncated}</p>}
        </>
      )}
    </div>
  );
}
