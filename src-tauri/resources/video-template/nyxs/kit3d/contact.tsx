import { useFrame, useThree } from "@react-three/fiber";
import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { auditing, noteProp, useCompositionFrame } from "./audit";
import { addBody, removeBody, type Body as Measured } from "./contactField";
import type { Solid } from "./place";
import { useWorld } from "./World";

// Bodies of a world for the check: what hands are measured against and the props that must not slide
// (`contactField.ts`, `lib/auditHands.mjs`). Outside a check nothing is registered or noted.

export type BodyOptions = {
  /** What the check's report calls it: "the thermostat", "the parked car". */
  name: string;
  /** Hands are measured against it (default true; anything over 2.5 m is left out by itself). */
  touch?: boolean;
  /** It stands on something and must not slide over it unless it rolls (default true for models and cars). */
  rests?: boolean;
  /** Metres its wheels rolled forward since the frame before. */
  roll?: number;
  /** False while what `ref` points at isn't there yet (a model loading). */
  ready?: boolean;
};

/** Registers what `ref` points at as a body of its world, while it is mounted, and notes it when it moves. */
export function useBody(ref: React.RefObject<THREE.Object3D | null>, o: BodyOptions) {
  const scene = useThree((s) => s.scene);
  const { frame } = useWorld();
  const at = useCompositionFrame();
  const body = useRef<Measured | null>(null);
  const roll = useRef(0);
  roll.current = o.roll ?? 0;
  const { name, touch = true, rests = true, ready = true } = o;
  useEffect(() => {
    if (!auditing() || !ready || !ref.current) return;
    const b = addBody(scene, { name, object: ref.current, touch, rests, roll: () => roll.current });
    body.current = b;
    return () => {
      removeBody(scene, b);
      body.current = null;
    };
  }, [scene, name, touch, rests, ready, ref]);
  useFrame(({ camera }) => {
    const b = body.current;
    if (at === null || !b?.rests) return;
    noteProp(b, at, frame, camera);
  });
}

/**
 * Something hands may touch or that rests on something, measured by the check like the kit's models: a thing a
 * scene builds of its own meshes (a thermostat on a wall, a roulette wheel). It draws its children as they are.
 */
export const Touchable: React.FC<{ name: string; rests?: boolean; touch?: boolean; children?: React.ReactNode } & {
  position?: readonly [number, number, number];
  rotation?: readonly [number, number, number];
  scale?: number | readonly [number, number, number];
}> = ({ name, rests = false, touch = true, children, position, rotation, scale }) => {
  const ref = useRef<THREE.Group>(null);
  useBody(ref, { name, rests, touch });
  return (
    <group ref={ref} position={position as [number, number, number] | undefined} rotation={rotation as [number, number, number] | undefined} scale={scale as number | [number, number, number] | undefined}>
      {children}
    </group>
  );
};

/** A stage's solids as bodies of the world, in a check: hands that go into a counter or a wall are told. */
export const StageSolids: React.FC<{ solids: Readonly<Record<string, Solid>> }> = ({ solids }) => {
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    if (!auditing()) return;
    const made = Object.entries(solids).map(([name, s]) => addBody(scene, { name, box: { min: s.min, max: s.max }, touch: true, rests: false }));
    return () => made.forEach((b) => removeBody(scene, b));
  }, [scene, solids]);
  return null;
};
