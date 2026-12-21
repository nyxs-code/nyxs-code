// Vapour of a breath in cold air, drawn with the kit's soft puffs (`breath.ts` says when and where).
import React from "react";
import { useVideoConfig } from "remotion";
import { breathBits } from "./breath";
import { puffTexture, SoftBits } from "./fxreal";
import { rad, type Vec3 } from "./math";
import { useWorld } from "./World";

// A translucent grey-white: lit by a bright sky it stays under #c8c4bc, so it never glows like a lamp.
const MOUTH_COLOR = "#aaaaa7";

/** Puffs drawn inside a head or a muzzle's group: they turn with it, face the camera and drift with the world's wind. */
export const BreathIn: React.FC<{
  seed: number;
  talking?: (frame: number) => number;
  mouth: Vec3;
  unit: number;
  size?: number;
  /** The head, in the same space: no puff covers it from the camera. */
  clearOf?: { center: Vec3; radius: number };
}> = ({ clearOf, ...p }) => {
  const { frame, wind } = useWorld();
  const { fps } = useVideoConfig();
  const life = Math.max(8, Math.round(0.8 * fps));
  return (
    <SoftBits
      texture={puffTexture(p.seed % 3)}
      color={MOUTH_COLOR}
      bits={breathBits(frame, fps, { ...p, wind })}
      max={Math.ceil(life / 2) + 2}
      inParent
      clearOf={clearOf}
    />
  );
};

/**
 * Vapour of a breath in cold air, for any mouth that isn't a `Figure`'s (an animal, a horse): `position` in metres,
 * `turn` the degrees it faces (0 looks at the usual camera, +z). A `Figure` breathes with `breath`, or everyone in a
 * `<World cold>`.
 */
export const Breath: React.FC<{ position: Vec3; turn?: number; seed?: number; talk?: number | ((frame: number) => number); size?: number }> = ({ position, turn = 0, seed = 1, talk, size = 1 }) => (
  <group position={position as [number, number, number]} rotation-y={rad(turn)}>
    <BreathIn seed={seed} talking={typeof talk === "number" ? () => talk : talk} mouth={[0, 0, 0]} unit={1} size={size} />
  </group>
);
