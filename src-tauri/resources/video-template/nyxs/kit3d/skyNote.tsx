import { useFrame } from "@react-three/fiber";
import type React from "react";
import { useMemo } from "react";
import { AUDIT_MARK, useCompositionFrame } from "./audit";
import { skyLine, skyWork } from "./skyLine";

/** The sky changes slowly with the camera: every other frame is enough, and the check takes the nearest. */
const EVERY = 2;

/** In a check, notes where the sky is on every other frame (`k: "sky"`, `top` per column); nothing outside one. */
export const SkyNote: React.FC = () => {
  const at = useCompositionFrame();
  const work = useMemo(skyWork, []);
  useFrame(({ scene, camera }) => {
    if (at === null || at % EVERY) return;
    console.log(AUDIT_MARK + JSON.stringify({ k: "sky", f: at, top: skyLine(scene, camera, work) }));
  });
  return null;
};
