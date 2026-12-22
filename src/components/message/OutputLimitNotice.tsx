import type { OutputLimitHit } from "@/lib/agentTurn";
import { useTranslations } from "@/lib/i18n";
import { ReplyWarning } from "./ReplyWarning";

const SETTING = "generation.maxOutputTokens";

/** Under a reply where the model ran out of output tokens: cut off (a warning), or cut while
 *  thinking and recovered by the one retry (a quieter note). */
export function OutputLimitNotice({ hit }: { hit: OutputLimitHit }) {
  const t = useTranslations().chatUi;
  const [before, after = ""] = t.outputLimitHint.replace("{limit}", hit.limit?.toLocaleString() ?? "").split("{setting}");
  return (
    <ReplyWarning quiet={!hit.cut}>
      {hit.cut ? t.outputLimitCut : t.outputLimitRetried}
      {hit.limit !== undefined && (
        <>
          {" "}
          {before}
          <code className="rounded-[6px] bg-bg-200 px-1 py-px font-mono text-[12px]">{SETTING}</code>
          {after}
        </>
      )}
    </ReplyWarning>
  );
}
