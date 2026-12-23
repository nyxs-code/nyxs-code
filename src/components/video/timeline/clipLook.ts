import type { ClipType } from "@/lib/video/timelineSchema";

/** Colours per clip type, solid and the same on every theme: a clip is told by its colour from
 *  across the timeline. `name` sits on the clip's own colour, over its wave. */
export const CLIP_LOOK: Record<ClipType | "music", { box: string; name: string; wave: string }> = {
  video: { box: "bg-[#27465c]", name: "bg-black/55 text-white", wave: "" },
  image: { box: "bg-[#1f5560]", name: "bg-black/55 text-white", wave: "" },
  audio: { box: "bg-[#1f5f56]", name: "bg-[#1f5f56] text-[#d2fff4]", wave: "stroke-[#7fe0cd]" },
  music: { box: "bg-[#4a3b78]", name: "bg-[#4a3b78] text-[#e6dcff]", wave: "stroke-[#a893ec]" },
  text: { box: "bg-[#e8b45c]", name: "text-[#3a2604]", wave: "" },
  captions: { box: "bg-[#ef9a6b]", name: "text-[#431c07]", wave: "" },
  shape: { box: "bg-[#8f86e6]", name: "text-[#1c1547]", wave: "" },
  scene: { box: "bg-[#a3446f]", name: "text-[#ffe6f0]", wave: "" },
};
