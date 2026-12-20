import { useMemo } from "react";
import { beatsOfClip, beatsThatFit, isSongClip } from "@/lib/video/beats";
import { useShownSong } from "@/lib/video/beatStore";
import type { Clip } from "@/lib/video/timelineSchema";
import type { MediaProject } from "./mediaCache";

interface Props {
  clip: Clip;
  project: MediaProject | null;
  fps: number;
  zoom: number;
  height: number;
  /** The part of the clip on screen, in px from its start. */
  visFrom: number;
  visTo: number;
}

/** The song's beats over its clip: tall for the strong ones, short for the rest. */
export function BeatMarks(p: Props) {
  return isSongClip(p.clip) && p.clip.beats ? <Marks {...p} clip={p.clip} /> : null;
}

function Marks({ clip, project, fps, zoom, height, visFrom, visTo }: Props & { clip: Extract<Clip, { assetId: string; trimStart: number }> }) {
  const song = useShownSong(project, clip.assetId);
  const beats = useMemo(() => (song ? beatsThatFit(beatsOfClip(clip, song, fps), zoom) : []), [clip, song, fps, zoom]);
  if (!beats.length) return null;
  const path = (strong: boolean) =>
    beats
      .filter((b) => b.strong === strong)
      .map((b) => Math.round((b.frame - clip.from) * zoom) + 0.5)
      .filter((x) => x >= visFrom && x <= visTo)
      .map((x) => `M${x} ${strong ? 0 : Math.round(height * 0.68)}V${height}`)
      .join("");
  return (
    <svg data-beats className="pointer-events-none absolute left-0 top-0 stroke-white" width={Math.max(1, visTo)} height={height} aria-hidden>
      <path d={path(false)} fill="none" strokeOpacity={0.5} />
      <path d={path(true)} fill="none" strokeOpacity={0.9} />
    </svg>
  );
}
