import { useEffect, useState } from "react";
import { useTranslations, type Translations } from "@/lib/i18n";
import { MOTION_CATEGORIES, MOTION_PRESET_LIST, OLD_MOTION_PRESETS, type MotionCategory } from "@/lib/video/motionPresets";
import { Segmented } from "../inspector/fields";
import { setMotionDragData, setMoveDragData } from "../timeline/dnd";
import { CategoryChips } from "./CategoryChips";
import { countBy } from "./countBy";
import { setLibraryViews, useLibraryViews } from "./libraryTab";
import { MotionPicture } from "./MotionPicture";
import { applyMotion, clearMotionNotice, selectedMotionClips, useMotionNotice, type MotionNotice } from "./motionActions";
import { applyMove, selectedClips } from "./moveActions";
import { MOVE_CARDS, MOVE_SIDES, moveName, type MoveSide } from "./moveCards";
import { MovePicture } from "./MovePicture";
import { PanelCard, PanelCards, PanelHeader, PanelNotice, PanelSearch } from "./PanelChrome";

/** The Motion tab: what makes a clip come in, repeat and leave, and the camera moves. */
export function MotionPanel() {
  const t = useTranslations().videoLibrary;
  const { motion } = useLibraryViews();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader title={t.motion} />
      <div className="shrink-0 px-3 pb-1.5">
        <Segmented value={motion} options={[{ value: "moves", label: t.viewMoves }, { value: "camera", label: t.viewCamera }]} onChange={(view) => setLibraryViews({ motion: view })} />
      </div>
      {motion === "moves" ? <Moves /> : <CameraMoves />}
    </div>
  );
}

/** Why a card of the movement didn't go on; shown until another does. */
export function MotionNoticeStrip() {
  const t = useTranslations().videoLibrary;
  const notice = useMotionNotice();
  useEffect(() => () => clearMotionNotice(), []);
  return notice && <PanelNotice text={noticeText(notice, t)} onDismiss={clearMotionNotice} dismissLabel={t.dismiss} />;
}

function noticeText(n: NonNullable<MotionNotice>, t: Translations["videoLibrary"]): string {
  if (n.kind === "error") return t.motionFailed.replace("{error}", n.message);
  return { camera: t.motionNoClip, move: t.moveNoClip, text: t.textMotionNoClip }[n.of];
}

function Moves() {
  const { videoLibrary: t, videoPanel: tp } = useTranslations();
  const { side } = useLibraryViews();
  const [query, setQuery] = useState("");
  const sides: Record<MoveSide, string> = { in: tp.animationIn, loop: tp.motionLoop, out: tp.animationOut };
  const q = query.trim().toLowerCase();
  const found = MOVE_CARDS.filter((c) => !q || [moveName(c.side, c.card, t), c.card, sides[c.side]].some((n) => n.toLowerCase().includes(q)));
  const shown = found.filter((c) => !side || c.side === side);
  return (
    <>
      <div className="shrink-0 space-y-1.5 px-3 pb-2.5">
        <PanelSearch value={query} onChange={setQuery} placeholder={t.searchMotion} />
        <CategoryChips categories={MOVE_SIDES} counts={countBy(MOVE_SIDES, (s) => found.filter((c) => c.side === s).length)} total={found.length} allLabel={t.allCategories} labels={sides} value={side} onChange={(next) => setLibraryViews({ side: next })} />
      </div>
      <MotionNoticeStrip />
      <PanelCards empty={shown.length ? null : t.noMotion} hint={t.moveHint}>
        {shown.map(({ side: of, card }) => (
          <PanelCard
            key={`${of}:${card}`}
            label={moveName(of, card, t)}
            // Among all of them, two cards may have the same name.
            note={side ? null : { text: sides[of] }}
            onDragStart={(dt) => setMoveDragData(dt, of, card)}
            onUse={() => applyMove(of, card, selectedClips())}
            picture={(playing) => (
              <div className="relative aspect-video">
                <MovePicture side={of} card={card} playing={playing} />
              </div>
            )}
          />
        ))}
      </PanelCards>
    </>
  );
}

function CameraMoves() {
  const t = useTranslations().videoLibrary;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<MotionCategory | null>(null);
  const q = query.trim().toLowerCase();
  const found = MOTION_PRESET_LIST.filter(
    (p) => !q || t.motionPresets[p.id].toLowerCase().includes(q) || p.id.replace(/-/g, " ").includes(q) || t.motionCategories[p.category].toLowerCase().includes(q),
  );
  const shown = found.filter((p) => !category || p.category === category);
  return (
    <>
      <div className="shrink-0 space-y-1.5 px-3 pb-2.5">
        <PanelSearch value={query} onChange={setQuery} placeholder={t.searchMotion} />
        <CategoryChips categories={MOTION_CATEGORIES} counts={countBy(MOTION_CATEGORIES, (c) => found.filter((p) => p.category === c).length)} total={found.length} allLabel={t.allCategories} labels={t.motionCategories} value={category} onChange={setCategory} />
      </div>
      <MotionNoticeStrip />
      <PanelCards empty={shown.length ? null : t.noMotion} hint={t.motionHint}>
        {shown.map((p) => (
          <PanelCard
            key={p.id}
            label={t.motionPresets[p.id]}
            note={OLD_MOTION_PRESETS.includes(p.id) ? null : { text: t.newBadge, accent: true }}
            onDragStart={(dt) => setMotionDragData(dt, p.id)}
            onUse={() => applyMotion(p.id, selectedMotionClips())}
            picture={(playing) => <MotionPicture preset={p.id} playing={playing} />}
          />
        ))}
      </PanelCards>
    </>
  );
}
