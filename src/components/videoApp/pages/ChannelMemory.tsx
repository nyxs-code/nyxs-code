import type { ReactNode } from "react";
import { useTranslations } from "@/lib/i18n";
import type { IdeaState, Memory } from "@/lib/video/channelMemory";
import { SectionHead } from "../home/SectionHead";

/** The newest of each kind; the agent's channel tools have the rest. */
const MOST = 6;
/** What is still to be made goes first. */
const ORDER: IdeaState[] = ["chosen", "proposed", "made", "rejected"];

interface Line {
  id: string;
  text: string;
  why: string;
  state?: string;
}

/** What Nyxs remembers of the channel: ideas, what was decided and what the user asked for. Only shown:
 *  it's written and corrected by talking to the agent. */
export function ChannelMemory({ memory }: { memory: Memory }) {
  const t = useTranslations().videoApp;
  const states: Record<IdeaState, string> = { proposed: t.chIdeaProposed, chosen: t.chIdeaChosen, made: t.chIdeaMade, rejected: t.chIdeaRejected };
  const newest = <T extends { at: number }>(list: T[]) => [...list].sort((a, b) => b.at - a.at);
  const ideas = newest(memory.ideas).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const columns: { title: string; lines: Line[] }[] = [
    { title: t.chIdeas, lines: ideas.map((i) => ({ id: i.id, text: i.title, why: i.pitch, state: states[i.state] })) },
    { title: t.chDecisions, lines: newest(memory.decisions).map((d) => ({ id: d.id, text: d.what, why: d.why })) },
    { title: t.chNotes, lines: newest(memory.notes).map((n) => ({ id: n.id, text: n.what, why: n.why })) },
  ].filter((c) => c.lines.length > 0);

  return (
    <section aria-labelledby="video-channel-memory" className="mt-8">
      <SectionHead id="video-channel-memory" title={t.chMemory} />
      {columns.length === 0 ? (
        <p className="rounded-[8px] border border-dashed border-bg-300 bg-bg-0/60 px-6 py-8 text-center text-[12.5px] leading-relaxed text-text-400">{t.chNoMemory}</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] items-start gap-3">
          {columns.map((c) => (
            <Column key={c.title} title={c.title}>
              {c.lines.slice(0, MOST).map((l) => (
                <li key={l.id} className="border-t border-bg-300 px-3.5 py-2.5">
                  <p className="flex items-start gap-2 text-[12.5px] leading-[18px] text-text-100">
                    <span className="min-w-0 flex-1 break-words">{l.text}</span>
                    {l.state && <span className="shrink-0 rounded-[4px] bg-bg-200 px-1.5 text-[10.5px] font-medium leading-[18px] text-text-300">{l.state}</span>}
                  </p>
                  {l.why && <p className="mt-0.5 line-clamp-3 break-words text-[11.5px] leading-4 text-text-400">{l.why}</p>}
                </li>
              ))}
            </Column>
          ))}
        </div>
      )}
    </section>
  );
}

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-[8px] border border-bg-300 bg-bg-100">
      <h3 className="px-3.5 py-2.5 text-[12px] font-medium text-text-300">{title}</h3>
      <ul>{children}</ul>
    </div>
  );
}
