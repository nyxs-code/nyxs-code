import { useState } from "react";
import { Bot } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import { UserAvatar } from "@/components/settings/UserAvatar";
import { currentUserId, useArtifactPresence, type PresenceUser } from "@/lib/artifacts/sharing";

const MAX = 4;

/** A shared artifact's header: a "Live" dot, who else is in it as stacked avatars (four and
 *  "+n"), and an agent badge while someone's agent edits it. On hover, a card lists each person
 *  and where they are. */
export function PresenceStack({ artifactId }: { artifactId: string }) {
  const t = useTranslations().artifacts;
  const me = currentUserId();
  const people = useArtifactPresence(artifactId).filter((p) => p.userId !== me);
  const [hover, setHover] = useState(false);
  const nameOf = (p: PresenceUser) => p.name?.trim() || t.someone;
  const agent = people.find((p) => p.agent);
  const shown = people.slice(0, MAX);
  const more = people.length - shown.length;

  return (
    <div className="relative flex items-center gap-1.5" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}>
      <span className="inline-flex items-center gap-1 text-[12px] text-text-400" data-tooltip={people.length ? undefined : t.liveHint}>
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        {t.live}
      </span>
      {people.length > 0 && (
        <span tabIndex={0} role="group" aria-label={t.peopleHere.replace("{n}", String(people.length))} className="flex items-center -space-x-1.5 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent">
          {shown.map((p) => (
            <span key={p.userId} className="relative rounded-full ring-2 ring-bg-0">
              <UserAvatar user={{ email: "", name: nameOf(p), picture: p.picture }} own={false} className="size-6 text-[10px]" />
            </span>
          ))}
          {more > 0 && <span className="relative flex size-6 items-center justify-center rounded-full bg-bg-300 text-[10px] font-medium text-text-200 ring-2 ring-bg-0">+{more}</span>}
        </span>
      )}
      {agent && (
        <span className="inline-flex h-5 items-center gap-1 rounded-[6px] bg-accent/10 px-1.5 text-[11.5px] text-accent" aria-label={t.agentEditing.replace("{name}", nameOf(agent))}>
          <Bot className="h-3 w-3" />
          {t.agentBadge}
        </span>
      )}
      {hover && people.length > 0 && (
        <div data-webview-hole className="app-tooltip pointer-events-none absolute right-0 top-full z-50 mt-2 min-w-[180px] px-2.5 py-2 shadow-xl">
          <ul className="flex flex-col gap-1.5">
            {people.map((p) => (
              <li key={p.userId} className="flex items-center gap-2 whitespace-nowrap text-[12px]">
                <UserAvatar user={{ email: "", name: nameOf(p), picture: p.picture }} own={false} className="size-4 text-[8px]" />
                <span className="font-medium">{nameOf(p)}</span>
                {(p.where || p.agent) && (
                  <span className="app-tooltip-muted">
                    {p.agent ? t.agentEditing.replace("{name}", nameOf(p)) : t.presenceIn.replace("{where}", p.where ?? "")}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
