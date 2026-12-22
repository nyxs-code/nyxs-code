import type { ReplyStop } from "@/lib/replyStop";
import { useTranslations } from "@/lib/i18n";
import { ReplyWarning } from "./ReplyWarning";

/** Under a reply the provider stopped: without it the turn just ended, often with nothing written. */
export function ReplyStoppedNotice({ stop }: { stop: ReplyStop }) {
  const t = useTranslations().chatUi;
  return <ReplyWarning>{stop.reason === "safety" ? t.replyStoppedSafety : t.replyStoppedSchema}</ReplyWarning>;
}
