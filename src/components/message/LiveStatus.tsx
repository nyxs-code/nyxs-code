import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { onFrame } from "@/lib/frameClock";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { Orb } from "@/components/ui/thinking-orbs";
import { TextShimmer } from "@/components/ui/text-shimmer";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { TOOL_VERBS } from "./toolFormat";
import { elapsedLabel, liveElapsedLabel, orbLookFor, tokensLabel, type LiveTurn } from "./liveFormat";
import { liveGenSpeed, speedLabel } from "@/lib/genSpeed";

function usePhaseLabel(live: LiveTurn): string {
  const tr = useTranslations();
  const tMsg = tr.message;
  switch (live.phase) {
    case "thinking":
      return tMsg.reasoningActive;
    case "tool": {
      const verb = live.tool ? (tr.toolVerbs[live.tool] ?? TOOL_VERBS[live.tool])?.[0] : undefined;
      return verb ? `${verb}…` : tMsg.usingTool;
    }
    case "writing":
      return tMsg.writing;
    case "confirm":
      return tMsg.waitingPermission;
    case "ask":
      return tMsg.waitingAnswer;
    case "compacting":
      return tMsg.compactingLive;
    case "retrying":
      if (live.queued) return tMsg.queuedLive;
      return live.rateLimited ? tMsg.rateLimitedLive : tMsg.retryingLive;
    default:
      return live.wake ? tMsg.backgroundLive : tMsg.working;
  }
}

/** The turn's clock, written straight into its span on the animations' beat (frameClock.ts): no
 *  render of its own, and no change sent to the compositor between beats. One that came on a timer
 *  of its own (every 100 ms) made Chromium open the canvas and style sequences of the orb and the
 *  shimmer again ten times a second, and those are what pile up over a long session. */
function LiveClock({ startedAt }: { startedAt: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  // Before the first paint. The text rendered never changes, so a render of the row leaves what was
  // written here alone.
  useLayoutEffect(() => {
    let shown = "";
    const paint = () => {
      const label = liveElapsedLabel(Date.now() - startedAt);
      // Into React's own text node, so a render of the row and this never fight over it.
      const text = ref.current?.firstChild;
      if (label !== shown && text) text.nodeValue = shown = label;
    };
    paint();
    return onFrame(30, paint);
  }, [startedAt]);
  return <span ref={ref}>{liveElapsedLabel(0)}</span>;
}

export function LiveStatus({ live, chatId }: { live: LiveTurn; chatId?: string }) {
  const tr = useTranslations();
  const tUi = tr.chatUi;
  const tMsg = tr.message;
  const [now, setNow] = useState(() => Date.now());
  // The writing speed of the last seconds, read with the second's tick (it lives outside React).
  const [speed, setSpeed] = useState<number | null>(null);
  useEffect(() => {
    const id = setInterval(() => {
      const at = Date.now();
      setNow(at);
      setSpeed(liveGenSpeed(chatId, at));
    }, 1000);
    return () => clearInterval(id);
  }, [chatId]);

  const waiting = live.phase === "confirm" || live.phase === "ask";
  const label = usePhaseLabel(live);
  const orb = orbLookFor(live);
  const orbKey = `${orb.state ?? "base"}-${orb.variant ?? "default"}`;
  const travel = useReducedMotion() ? 0 : 8;
  const tokens = typeof live.tokens === "number" && live.tokens > 0 ? tokensLabel(live.tokens) : "";
  const speedText = speed ? speedLabel(speed) : "";
  const tip = waiting ? "" : tUi.escToStop;

  return (
    <div className="mt-3 flex items-center gap-2 text-[12px] text-text-400" data-tooltip={tip || undefined}>
      <span className="relative inline-flex shrink-0 w-5 h-5">
        <AnimatePresence mode="wait" initial={false}>
          <m.span
            key={orbKey}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className={cn("inline-flex", waiting ? "text-text-400" : "text-text-300")}
          >
            <Orb {...orb} size={20} dotSize={1.6} />
          </m.span>
        </AnimatePresence>
      </span>
      <span className="tabular-nums">
        <LiveClock startedAt={live.startedAt} />
        {tokens && ` · ${tokens}`}
        {speedText && ` · ${speedText}`}
      </span>
      <span aria-hidden>·</span>
      <span className="relative inline-flex overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          <m.span
            key={label}
            initial={{ opacity: 0, y: travel }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -travel }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="inline-flex"
          >
            {waiting ? (
              <span className="font-medium text-text-300">{label}</span>
            ) : (
              <TextShimmer className="text-[12px] font-medium">{label}</TextShimmer>
            )}
          </m.span>
        </AnimatePresence>
      </span>
      {/* Apart from the label, so the countdown doesn't replay its animation every second. */}
      {live.phase === "retrying" && live.retryAt && live.retryAt > now && (
        <>
          <span aria-hidden>·</span>
          <span className="tabular-nums">{tMsg.retryIn.replace("{time}", elapsedLabel(live.retryAt - now))}</span>
        </>
      )}
    </div>
  );
}
