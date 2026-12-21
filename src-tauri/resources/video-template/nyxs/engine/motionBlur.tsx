import React from "react";
import { smearFolds, type Smear } from "./motionLook";

/** The same trail always gives the same id, and any change another one: a filter that changes while its id
 *  stays can be drawn a frame late. */
export const smearId = (s: Smear, folds: number): string => `nyxs-smear-${Math.round(s.dx * 10)}_${Math.round(s.dy * 10)}_${Math.round(s.sigma * 10)}_${folds}`;

/**
 * The trail a clip leaves while it moves, as one filter of the clip itself: the picture laid over itself at
 * steps along its path, each fold halving the step, so 5 folds are 32 copies. It goes in any direction and
 * needs no element of its own, which would load a video again when the blur is put on.
 */
export const SmearFilter: React.FC<{ smear: Smear; most: number; id: string; box: { width: number; height: number } }> = ({ smear, most, id, box }) => {
  const { dx, dy, sigma } = smear;
  const length = Math.hypot(dx, dy);
  const folds = length < 0.5 ? 0 : Math.min(most, smearFolds(length));
  const copies = 2 ** folds;
  // A last soft pass along the path hides what is left between two copies.
  const softX = Math.max(sigma, (Math.abs(dx) / copies) * 0.4);
  const softY = Math.max(sigma, (Math.abs(dy) / copies) * 0.4);
  // How far it leaves the clip's box, in shares of it.
  const outX = (Math.abs(dx) / 2 + softX * 3 + 2) / Math.max(1, box.width);
  const outY = (Math.abs(dy) / 2 + softY * 3 + 2) / Math.max(1, box.height);
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden>
      <defs>
        <filter
          id={id}
          filterUnits="objectBoundingBox"
          primitiveUnits="userSpaceOnUse"
          x={-outX}
          y={-outY}
          width={1 + outX * 2}
          height={1 + outY * 2}
          colorInterpolationFilters="sRGB"
        >
          {Array.from({ length: folds }, (_, i) => {
            const from = i === 0 ? "SourceGraphic" : `fold${i - 1}`;
            const x = dx / 2 ** (i + 2);
            const y = dy / 2 ** (i + 2);
            return (
              <React.Fragment key={i}>
                <feOffset in={from} dx={x} dy={y} result={`ahead${i}`} />
                <feOffset in={from} dx={-x} dy={-y} result={`back${i}`} />
                <feComposite in={`ahead${i}`} in2={`back${i}`} operator="arithmetic" k1={0} k2={0.5} k3={0.5} k4={0} result={`fold${i}`} />
              </React.Fragment>
            );
          })}
          <feGaussianBlur in={folds ? `fold${folds - 1}` : "SourceGraphic"} stdDeviation={`${softX} ${softY}`} />
        </filter>
      </defs>
    </svg>
  );
};
