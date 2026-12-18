import { useEffect, useMemo, useState } from "react";
import { Paperclip, TriangleAlert, X } from "lucide-react";
import { Message, type ChatMessage } from "@/components/Message";
import { Orb } from "@/components/ui/thinking-orbs";
import { TextShimmer } from "@/components/ui/text-shimmer";
import { cloudSessions } from "@/lib/cloud/cloudAccount";
import type { CloudOpenSession, CloudWaiting } from "@/lib/cloud/cloudSessions";
import { cloudStatusLine, refusalText } from "@/lib/cloud/cloudTexts";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** With the session at rest, a message looks as it will in the conversation while it gets there, and
 *  the line under it says what it waits for. */
function Arriving({ session, item }: { session: string; item: CloudWaiting }) {
  const { id, text, files, device } = item;
  const message = useMemo((): ChatMessage => {
    const images = files.filter((f) => f.preview).map((f) => ({ mediaType: f.type, name: f.name, dataUrl: f.preview! }));
    const documents = files.filter((f) => !f.preview).map((f) => ({ name: f.name, mime: f.type, size: f.size ?? 0 }));
    return { id, role: "user", content: text, ...(images.length ? { images } : {}), ...(documents.length ? { documents } : {}), ...(device ? { device } : {}) };
  }, [id, text, files, device]);
  return (
    <div data-cloud-waiting={id} className="group/waiting relative">
      <Message message={message} chatId={session} canFork={false} />
      <TakeBack session={session} id={id} className="absolute bottom-3 right-4 group-hover/waiting:opacity-100" />
    </div>
  );
}

function TakeBack({ session, id, className }: { session: string; id: string; className: string }) {
  const t = useTranslations().cloudSessions;
  return (
    <button
      type="button"
      onClick={() => void cloudSessions().withdraw(session, id).catch(() => undefined)}
      className={cn("rounded p-0.5 text-text-400 opacity-0 transition-opacity hover:text-text-100 focus-visible:opacity-100", className)}
      data-tooltip={t.takeBack}
      aria-label={t.takeBack}
    >
      <X className="h-3 w-3" />
    </button>
  );
}

/** A message that waits for the end of a step, as the queue's bubble (MessageQueue), or that the
 *  server didn't take. */
function Waiting({ session, item }: { session: string; item: CloudWaiting }) {
  const t = useTranslations().cloudSessions;
  const queued = !item.refused;
  const note = item.refused ? null : [queued ? t.queued : null, item.device ? t.from.replace("{device}", item.device) : null].filter(Boolean).join(" · ");
  const pictures = item.files.filter((f) => f.preview);
  const files = item.files.filter((f) => !f.preview);
  return (
    <div data-cloud-waiting={item.id} className={"group flex justify-end px-4 py-2 animate-fade-in"}>
      <div className="flex max-w-[80%] flex-col items-end">
        <div className={"flex flex-col items-end gap-1.5 opacity-70"}>
          {item.files.length > 0 && (
            <div className="flex flex-wrap justify-end gap-1.5">
              {pictures.map((f) => (
                <img key={f.id} src={f.preview} alt={f.name} className={"h-14 w-14 rounded border border-bg-300 object-cover"} />
              ))}
              {files.map((f) => (
                <span key={f.id} className="inline-flex max-w-[14rem] items-center gap-1 rounded-md border border-bg-300 bg-bg-100 px-2 py-1 text-[12px] text-text-300">
                  <Paperclip className="h-3 w-3 shrink-0" />
                  <span className="truncate">{f.name}</span>
                </span>
              ))}
            </div>
          )}
          {item.text && (
            <div className="w-fit max-w-full whitespace-pre-wrap rounded-[8px] bg-[color:var(--user-bubble)] px-3.5 py-1.5 text-text-100 [overflow-wrap:anywhere]">{item.text}</div>
          )}
        </div>
        <div className="mt-1 flex max-w-full items-center gap-1.5 text-[11.5px] text-text-400">
          <TakeBack session={session} id={item.id} className="group-hover:opacity-100" />
          {note && <span>{note}</span>}
          {item.refused && (
            <>
              <span className="text-danger">{refusalText(item.refused, t)}</span>
              <button type="button" onClick={() => cloudSessions().retry(session, item.id)} className="shrink-0 transition-colors hover:text-text-100">
                {t.retry}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A message is taken in a moment when there is a turn free. */
const LATE_MS = 8000;

/** What goes under a cloud session's conversation: the messages it hasn't read, and what they wait
 *  for when its computer isn't up. */
export function CloudTail({ session }: { session: CloudOpenSession }) {
  const tr = useTranslations();
  const first = session.waiting.find((w) => !w.refused)?.id;
  const [late, setLate] = useState<string | null>(null);
  useEffect(() => {
    if (!first) return;
    const timer = setTimeout(() => setLate(first), LATE_MS);
    return () => clearTimeout(timer);
  }, [first]);
  const line = cloudStatusLine(session, tr.cloudSessions, { late: !!first && late === first, working: tr.message.working });
  return (
    <>
      {session.waiting.map((item) =>
        session.working || item.refused ? <Waiting key={item.id} session={session.id} item={item} /> : <Arriving key={item.id} session={session.id} item={item} />,
      )}
      {line && (
        <div role="status" className="flex items-center gap-2 px-4 py-2 text-[12px] text-text-400 animate-fade-in">
          {line.busy ? (
            <>
              <span className="inline-flex h-5 w-5 shrink-0 text-text-300">
                <Orb state="background" size={20} dotSize={1.6} />
              </span>
              <TextShimmer>{line.text}</TextShimmer>
            </>
          ) : (
            <>
              <TriangleAlert aria-hidden className="h-4 w-4 shrink-0 text-warning" />
              <span>{line.text}</span>
            </>
          )}
        </div>
      )}
    </>
  );
}
