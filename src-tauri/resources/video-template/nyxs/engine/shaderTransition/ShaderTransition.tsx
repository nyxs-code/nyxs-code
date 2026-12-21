import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { continueRender, delayRender, staticFile } from "remotion";
import { loadLimit } from "../loadLimit";
import { TransitionPainter } from "./painter";
import { listenPair, readPair } from "./pair";
import { programProblem, type TransitionProgram } from "./program";

/** What is drawn when a program can't be read or doesn't compile: the two clips crossfade. */
export const CROSSFADE: TransitionProgram = {
  format: 1,
  id: "crossfade",
  passes: [
    {
      shader: `precision highp float;
varying vec2 uv;
uniform sampler2D from;
uniform sampler2D to;
uniform float progress;
void main() { gl_FragColor = mix(texture2D(from, uv), texture2D(to, uv), progress); }`,
      inputs: { from: "from", to: "to" },
    },
  ],
};

interface Loaded {
  program: TransitionProgram;
  images: Map<string, HTMLImageElement>;
  sequences: Map<string, HTMLImageElement[]>;
}

const loads = new Map<string, Promise<Loaded>>();

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Couldn't load ${url}`));
    img.src = url;
  });
}

/** A program and its pictures, read once per id for the whole page. */
export function loadProgram(id: string): Promise<Loaded> {
  let hit = loads.get(id);
  if (!hit) {
    hit = (async () => {
      const res = await fetch(staticFile(`transitions/${id}.json`));
      if (!res.ok) throw new Error(`transition ${id}: ${res.status}`);
      const program = (await res.json()) as TransitionProgram;
      const problem = programProblem(program);
      if (problem) throw new Error(`transition ${id}: ${problem}`);
      // A sequence may name one picture many times: each file is read once.
      const read = new Map<string, Promise<HTMLImageElement>>();
      const file = (f: string) => {
        let hit = read.get(f);
        if (!hit) read.set(f, (hit = loadImage(staticFile(`transitions/${id}/${f}`))));
        return hit;
      };
      const images = new Map<string, HTMLImageElement>();
      const sequences = new Map<string, HTMLImageElement[]>();
      await Promise.all([
        ...Object.entries(program.images ?? {}).map(async ([name, f]) => images.set(name, await file(f))),
        ...Object.entries(program.sequences ?? {}).map(async ([name, seq]) => sequences.set(name, await Promise.all(seq.files.map(file)))),
      ]);
      return { program, images, sequences };
    })();
    hit.catch(() => loads.delete(id));
    loads.set(id, hit);
  }
  return hit;
}

/** Asks for a program ahead of time, so the canvas has it when the transition starts. */
export function usePreloadProgram(id: string | undefined): void {
  useEffect(() => {
    if (id) void loadProgram(id).catch(() => undefined);
  }, [id]);
}

/**
 * The transition over the whole frame: both clips' frames (handed over by the clips themselves, see
 * `pair.ts`) through the program. Shown only while it plays; the clips hide meanwhile.
 */
export const ShaderTransition: React.FC<{
  /** The clip coming in, which names the pair. */
  pairId: string;
  programId: string;
  frame: number;
  durationInFrames: number;
  fps: number;
  width: number;
  height: number;
}> = ({ pairId, programId, frame, durationInFrames, fps, width, height }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const painterRef = useRef<TransitionPainter | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const timing = useRef({ frame, durationInFrames, fps });
  timing.current = { frame, durationInFrames, fps };

  useEffect(() => {
    const handle = delayRender(`Loading transition ${programId}`, { timeoutInMilliseconds: loadLimit() });
    let live = true;
    loadProgram(programId)
      .then((l) => live && setLoaded(l))
      .catch((e: unknown) => {
        console.warn(`[nyxs-video] transition ${programId} couldn't load, crossfading instead`, e);
        if (live) setLoaded({ program: CROSSFADE, images: new Map(), sequences: new Map() });
      })
      .finally(() => continueRender(handle));
    return () => {
      live = false;
    };
  }, [programId]);

  const draw = () => {
    const painter = painterRef.current;
    if (!painter) return;
    const { frame: f, durationInFrames: d, fps: r } = timing.current;
    const pair = readPair(pairId);
    painter.side("from", pair.from);
    painter.side("to", pair.to);
    painter.draw(Math.min(1, Math.max(0, f / Math.max(1, d))), f / r);
  };

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !loaded) return;
    let painter: TransitionPainter;
    try {
      painter = new TransitionPainter(canvas, width, height);
    } catch (e) {
      console.warn("[nyxs-video] no WebGL for a transition", e);
      return;
    }
    try {
      painter.use(loaded.program, loaded.images, loaded.sequences);
    } catch (e) {
      console.warn(`[nyxs-video] transition ${programId} didn't compile, crossfading instead`, e);
      painter.use(CROSSFADE, new Map());
    }
    painterRef.current = painter;
    draw();
    const off = listenPair(pairId, draw);
    return () => {
      off();
      painterRef.current = null;
      painter.dispose();
    };
    // `draw` reads everything it needs from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, pairId, width, height, programId]);

  useLayoutEffect(draw, [frame]);

  return <canvas ref={canvasRef} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />;
};
