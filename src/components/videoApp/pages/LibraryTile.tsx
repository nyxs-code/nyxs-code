import { useState } from "react";
import { AudioWaveform, Box, Loader2, Music, Play, Square } from "lucide-react";
import { CaptionPicture } from "@/components/video/library/CaptionPicture";
import { LookPicture } from "@/components/video/library/LookPicture";
import { MotionPicture } from "@/components/video/library/MotionPicture";
import type { MoveCard, MoveSide } from "@/components/video/library/moveCards";
import { MovePicture } from "@/components/video/library/MovePicture";
import { TextMotionPicture } from "@/components/video/library/TextMotionPicture";
import { TextPicture } from "@/components/video/library/TextPicture";
import { TransitionPicture } from "@/components/video/library/TransitionPicture";
import { musicPreviewUrl, playPreview, recordKind, stopPreview, usePreviewProgress, type Library } from "@/components/video/library/soundActions";
import type { LibraryCard } from "@/components/video/library/libraryCards";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { captionStyleById } from "@/lib/video/captionStyles";
import type { SfxKind } from "@/lib/video/sfxTool";
import { MUSIC_MOODS, MUSIC_PREVIEW_SECS, SFX_LOOPS } from "@/lib/video/soundPresets";
import { transitionPreset } from "@/lib/video/transitionPresets";
import { cn } from "@/lib/utils";
import { CardButton, CardItem } from "./cards";
import type { LibraryEntry } from "./libraryCatalog";

const errText = (e: unknown) => describeError(e, getTranslations(getLanguage()));

/** What the sounds need to be heard: the takes there are, and a project whose cache keeps the music's samples. */
export interface SoundSource {
  library: Library | null;
  project: { workspace: string; slug: string } | null;
  reload: () => void;
}

/** A card of the library. Its picture plays under the pointer, as in the editor; a sound only with its button. */
export function LibraryTile({ entry, open, sounds, onUse }: { entry: LibraryEntry; /** Its menu is open. */ open: boolean; sounds: SoundSource; onUse: (card: LibraryCard, x: number, y: number) => void }) {
  const { videoApp: t, videoLibrary: tl } = useTranslations();
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { card } = entry;
  const playing = over || open;
  const missing = card.type === "effect" && !!sounds.library?.missing.has(card.id) && !sounds.library.first.has(card.id);
  const use = (x: number, y: number) => {
    if (!missing) onUse(card, x, y);
  };
  return (
    <CardItem
      onMouseEnter={() => setOver(true)}
      onMouseLeave={() => setOver(false)}
      onContextMenu={(e) => {
        e.preventDefault();
        use(e.clientX, e.clientY);
      }}
      className={cn(open && "border-text-400")}
    >
      <CardButton
        menu
        name={entry.name}
        line={error ?? entry.line}
        aria-expanded={open}
        disabled={missing}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          // From the keyboard there is no pointer to open it at.
          if (e.detail === 0) use(r.left + 8, r.top + 8);
          else use(e.clientX, e.clientY);
        }}
        picture={<Picture entry={entry} playing={playing} sample={card.type === "text" ? tl.textSamples[card.id] : ""} sounds={sounds} />}
      />
      {missing ? (
        <RecordEffect kind={card.id} name={entry.name} onDone={sounds.reload} onError={setError} />
      ) : (
        (card.type === "effect" || card.type === "music") && <PlaySound card={card} name={entry.name} sounds={sounds} onError={(e) => setError(e && t.libPlayFailed.replace("{error}", e))} />
      )}
    </CardItem>
  );
}

function Picture({ entry, playing, sample, sounds }: { entry: LibraryEntry; playing: boolean; sample: string; sounds: SoundSource }) {
  const { card } = entry;
  switch (card.type) {
    case "music":
      return <MusicPicture index={MUSIC_MOODS.indexOf(card.id)} />;
    case "effect":
      return <EffectPicture kind={card.id} library={sounds.library} />;
    case "text":
      return <TextPicture template={card.id} sample={sample} playing={playing} scale={1.15} />;
    case "captions": {
      const def = captionStyleById(card.id);
      return def ? <CaptionPicture def={def} playing={playing} className="aspect-video [&>*]:[zoom:.8]" /> : null;
    }
    case "transition": {
      const preset = transitionPreset(card.id);
      return preset ? <TransitionPicture preset={preset} playing={playing} halfway /> : null;
    }
    case "move": {
      const [side, move] = card.id.split(":") as [MoveSide, MoveCard];
      return <MovePicture side={side} card={move} playing={playing} size="page" />;
    }
    case "text-motion":
      return <TextMotionPicture id={card.id} playing={playing} scale={1.6} />;
    case "motion":
      return <MotionPicture preset={card.id} playing={playing} />;
    case "color":
      return <LookPicture style={card.id} />;
    case "model":
      return <ModelPicture src={entry.picture} />;
  }
}

/** A mood's drawn wave: its own, the same every time. */
function wavePath(index: number): string {
  let s = index * 7 + 3;
  return Array.from({ length: 50 }, (_, i) => {
    s = (s * 9301 + 49297) % 233280;
    const half = 3 + (s / 233280) ** 1.6 * 16;
    return `M${i * 3 + 1.5} ${(20 - half).toFixed(1)}V${(20 + half).toFixed(1)}`;
  }).join("");
}

function MusicPicture({ index }: { index: number }) {
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[#1f5f56] text-[#d2fff4]">
      <Music aria-hidden className="h-4 w-4" />
      <svg aria-hidden viewBox="0 0 150 40" className="h-10 w-[150px] max-w-[88%]">
        <path d={wavePath(index)} fill="none" stroke="#7fe0cd" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function EffectPicture({ kind, library }: { kind: SfxKind; library: Library | null }) {
  const tl = useTranslations().videoLibrary;
  const take = library?.first.get(kind);
  const secs = take && take.secs.toLocaleString(getLanguage(), { maximumFractionDigits: take.secs < 10 ? 1 : 0 });
  return (
    <span className="absolute inset-0 flex items-center justify-center bg-[#3a2531] text-[#f4bfd0]">
      <AudioWaveform aria-hidden className="h-[26px] w-[26px]" />
      {secs && <span className="absolute bottom-1.5 right-1.5 rounded-[4px] bg-black/60 px-[5px] py-px text-[10.5px] font-semibold tabular-nums text-white">{SFX_LOOPS.includes(kind) ? tl.loop : tl.seconds.replace("{n}", secs)}</span>}
    </span>
  );
}

function ModelPicture({ src }: { src?: string | null }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="absolute inset-0 flex items-center justify-center bg-bg-200">
      {src && !failed ? <img src={src} alt="" draggable={false} loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-contain p-1.5" /> : <Box aria-hidden className="h-6 w-6 text-text-400" strokeWidth={1.5} />}
    </span>
  );
}

const CORNER = "absolute left-1.5 top-1.5 flex h-6 items-center justify-center rounded-[6px] bg-black/60 text-white hover:bg-black/80";

function PlaySound({ card, name, sounds, onError }: { card: Extract<LibraryCard, { type: "music" | "effect" }>; name: string; sounds: SoundSource; onError: (e: string | null) => void }) {
  const t = useTranslations().videoApp;
  const id = card.type === "music" ? `music:${card.id}` : `sfx:${card.id}`;
  const progress = usePreviewProgress(id);
  const [making, setMaking] = useState(false);
  const take = card.type === "effect" ? sounds.library?.first.get(card.id) : undefined;
  // Nothing to play it from yet: the music's samples are made in a project's cache.
  if (card.type === "effect" ? !take : !sounds.project) return null;
  const on = progress !== null;
  const press = async () => {
    onError(null);
    if (on) return stopPreview(id);
    if (take) return playPreview(id, take.url);
    if (card.type !== "music") return;
    setMaking(true);
    await (musicPreviewUrl(card.id, sounds.project) ?? Promise.reject(new Error()))
      .then((url) => playPreview(id, url, MUSIC_PREVIEW_SECS))
      .catch((e: unknown) => onError(errText(e)))
      .finally(() => setMaking(false));
  };
  return (
    <>
      <button type="button" onClick={() => void press()} disabled={making} aria-label={(on ? t.libStop : t.libListen).replace("{name}", name)} className={cn(CORNER, "w-6 focus-visible:opacity-100", on || making ? "opacity-100" : "opacity-0 group-hover:opacity-100")}>
        {making ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : on ? <Square className="h-3 w-3" fill="currentColor" /> : <Play className="h-3.5 w-3.5" fill="currentColor" />}
      </button>
      {on && <span aria-hidden className="pointer-events-none absolute left-0 top-0 h-0.5 bg-accent" style={{ width: `${Math.round(progress * 100)}%` }} />}
    </>
  );
}

/** An effect the user's library doesn't have yet: recorded with their key, as from its row in the editor. */
function RecordEffect({ kind, name, onDone, onError }: { kind: SfxKind; name: string; onDone: () => void; onError: (e: string | null) => void }) {
  const tl = useTranslations().videoLibrary;
  const [recording, setRecording] = useState(false);
  const failed = (error: string) => onError(tl.recordFailed.replace("{name}", name).replace("{error}", error));
  const record = async () => {
    setRecording(true);
    onError(null);
    await recordKind(kind)
      .then((r) => (r.failed?.length ? failed(r.failed.join("; ")) : onDone()))
      .catch((e: unknown) => failed(errText(e)))
      .finally(() => setRecording(false));
  };
  return (
    <button type="button" onClick={() => void record()} disabled={recording} className={cn(CORNER, "px-2 text-[11px] font-medium disabled:opacity-70")}>
      {recording ? tl.recording : tl.record}
    </button>
  );
}
