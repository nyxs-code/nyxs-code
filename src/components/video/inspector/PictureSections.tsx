import type { Translations } from "@/lib/i18n";
import { useTranslations } from "@/lib/i18n";
import { colorStyleOf, IMAGE_ADJUSTMENTS, withAdjustment, type ColorStyle, type ImageAdjustment } from "@/lib/video/colorPresets";
import type { Animatable, Asset, Clip } from "@/lib/video/timelineSchema";
import { applyColor } from "../library/colorActions";
import { LookPicture } from "../library/LookPicture";
import { openLibrary } from "../library/openLibrary";
import { useAssetThumbnail } from "../useAssetThumbnail";
import { AnimRow } from "./AnimRow";
import { keyLabels } from "./animatable";
import { Section, SectionAction } from "./fields";
import type { ClipEditor } from "./ClipInspector";
import { PickCards } from "./PickCards";

type T = Translations["videoPanel"];

/** The looks one click away; the Color tab has the rest. */
const QUICK_LOOKS: ColorStyle[] = ["original", "warm", "cinematic", "black-white"];

/** Ready colour looks on the clip's own picture. One that isn't among the quick ones takes the
 *  last place while the clip wears it. */
export function LooksSection({ clip, asset, workspace, slug, t }: { clip: Clip; asset: Asset | undefined; workspace: string; slug: string; t: T }) {
  const names = useTranslations().videoLibrary.colorStyles;
  const image = useAssetThumbnail(workspace, slug, asset);
  const current = colorStyleOf(clip.effects);
  const looks = current && !QUICK_LOOKS.includes(current) ? [...QUICK_LOOKS.slice(0, 3), current] : QUICK_LOOKS;
  return (
    <Section title={t.look} actions={<SectionAction label={t.lookAll} onClick={() => openLibrary("color")} />}>
      <PickCards
        label={t.look}
        value={current}
        cards={looks.map((style) => ({ id: style, name: names[style], picture: () => <LookPicture style={style} image={image} /> }))}
        onPick={(style) => applyColor(style, [clip.id])}
        box="aspect-square"
      />
    </Section>
  );
}

/** Brightness, contrast and saturation, 0 in the middle: the clip's own effects, moved from here. */
export function AdjustSection({ ed, t }: { ed: ClipEditor; t: T }) {
  const { clip } = ed;
  const labels: Record<ImageAdjustment, string> = { brightness: t.effectKinds.brightness, contrast: t.effectKinds.contrast, saturate: t.effectKinds.saturate };
  return (
    <Section title={t.imageAdjust}>
      {IMAGE_ADJUSTMENTS.map((kind) => {
        const effect = clip.effects?.find((e) => e.kind === kind);
        return (
          <AnimRow
            key={kind}
            label={labels[kind]}
            value={effect && "amount" in effect ? (effect.amount as Animatable<number>) : undefined}
            fallback={1}
            factor={100}
            offset={-100}
            range={[-100, 100]}
            min={-100}
            max={400}
            signed
            from={clip.from}
            durationInFrames={clip.durationInFrames}
            labels={keyLabels(t)}
            onChange={(v, phase) => {
              // 1.08 as typed, not 1.0800000000000001.
              const effects = withAdjustment(clip.effects, kind, typeof v === "number" ? Math.round(v * 100) / 100 : v);
              ed.edit({ effects: effects.length ? effects : undefined }, "effects", phase);
            }}
          />
        );
      })}
    </Section>
  );
}
