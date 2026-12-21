import React, { useCallback, useMemo } from "react";
import { AbsoluteFill } from "remotion";
import { followsMusic, type Asset, type Clip, type Timeline } from "./schema";
import { useTimelineFonts } from "./fonts";
import { setLightCopies, setSoundSources, type SoundSources } from "./assets";
import { TrackLayer } from "./Clip";
import { cutoutsOf, setCutouts, type CutoutSources } from "./cutout";
import { musicTable, type SoundLevels } from "./motionLook";

/** Attribute on the composition root; the player measures it to map canvas coordinates. */
export const ROOT_ATTR = "data-nyxs-root";

export type TimelineCompositionProps = {
  compositionId: string;
  timeline: Timeline;
  /** The sounds the app made for the clips; without its own, a clip plays its file as it is. */
  sounds?: SoundSources;
  /** The player only: a clip heard as it came, to compare. */
  originalSound?: string | null;
  /** The player's small versions of heavy footage, by asset id. A render never has them: it reads the originals. */
  lightCopies?: Record<string, string>;
  /** The people the app has cut out of the footage, by asset id. */
  cutouts?: CutoutSources;
  /** Pictures to look at may go out with a background that is still to be taken out; a video may not. */
  cutoutsLacking?: boolean;
  /** How loud each file sounds along it, by asset id, for the clips that move with the music. */
  levels?: SoundLevels;
  /** The player's In/Out loop: media clips inside it stay mounted for the whole span, so jumping
   *  back to In doesn't start a fresh, black <video>. Never set when rendering. */
  keepMounted?: { in: number; out: number } | null;
};

const NO_LEVELS: SoundLevels = {};

/** Renders one composition of a timeline.json. Used by Root.tsx (render/studio) and the Nyxs player. */
export const TimelineComposition: React.FC<TimelineCompositionProps> = ({ compositionId, timeline, sounds, originalSound, lightCopies, cutouts, cutoutsLacking, levels, keepMounted }) => {
  // A copy of the project that runs on its own carries them in its document.
  setSoundSources(sounds ?? (timeline as { sounds?: SoundSources }).sounds, originalSound);
  setLightCopies(lightCopies);
  const sources = cutouts ?? (timeline as { cutouts?: CutoutSources }).cutouts;
  setCutouts(sources, cutoutsLacking);
  const composition = timeline.compositions.find((c) => c.id === compositionId);
  if (!composition) {
    const ids = timeline.compositions.map((c) => `"${c.id}"`).join(", ");
    throw new Error(`Composition "${compositionId}" is not in timeline.json (it has ${ids || "none"}).`);
  }
  useTimelineFonts(timeline, composition);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `sources` is read through setCutouts.
  const people = useMemo(() => cutoutsOf(composition), [composition, sources, cutoutsLacking]);
  const assets = useMemo(() => new Map<string, Asset>(timeline.assets.map((a) => [a.id, a])), [timeline.assets]);

  const loud = levels ?? (timeline as { levels?: SoundLevels }).levels ?? NO_LEVELS;
  const musicOf = useCallback((clip: Clip) => (followsMusic(clip) ? musicTable(composition, loud, clip.motion?.loop?.sound) : null), [composition, loud]);

  return (
    <AbsoluteFill {...{ [ROOT_ATTR]: "" }} style={{ background: composition.background, overflow: "hidden" }}>
      {composition.tracks.map((track) =>
        track.hidden ? null : (
          <AbsoluteFill key={track.id}>
            <TrackLayer track={track} composition={composition} assets={assets} keepMounted={keepMounted ?? null} cutouts={people} musicOf={musicOf} />
          </AbsoluteFill>
        ),
      )}
    </AbsoluteFill>
  );
};
