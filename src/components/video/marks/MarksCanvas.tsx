import { useEffect, useRef, type PointerEvent } from "react";
import type { MarkTool } from "@/lib/video/marks";
import { drawMark } from "@/lib/video/marksSend";
import { barAside, useMarks, useMarksHidden } from "@/lib/video/marksStore";
import { MarksSurface } from "@/lib/video/marksSurface";
import { useStage } from "@/lib/video/stage";
import { getPlayhead, subscribePlayhead } from "@/lib/video/timelineStore";

interface Props {
  /** The project and composition on screen (`markPlace`). */
  place: string;
  composition: { width: number; height: number };
  /** What a press draws; null lets the pointer through to the player. */
  tool: MarkTool | null;
  color: string;
  /** A stroke begins: a playing video has to stop here, or what is under the mark moves while it's drawn. */
  onBegin?: () => void;
}

/** The canvas while there is something drawn or to draw with: a video without marks has none over it. */
export function MarksLayer(props: Props) {
  const drawn = useMarks(props.place).length > 0;
  return drawn || props.tool ? <MarksCanvas {...props} /> : null;
}

/** The marks over the player, as big as its page. The drawing itself is `MarksSurface`'s: a stroke renders nothing here. */
function MarksCanvas({ place, composition, tool, color, onBegin }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const surfaceRef = useRef<MarksSurface | null>(null);
  /** The canvas' corner in the window, read once for each stroke. */
  const cornerRef = useRef({ x: 0, y: 0 });
  /** Brings the bar back, which steps aside during a stroke. */
  const barBackRef = useRef<(() => void) | null>(null);
  const marks = useMarks(place);
  const hidden = useMarksHidden();
  const stage = useStage();
  const { width, height } = composition;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const surface = (surfaceRef.current = new MarksSurface(canvas));
    surface.setFrame(getPlayhead());
    const off = subscribePlayhead((frame) => surface.setFrame(frame));
    return () => {
      off();
      surface.destroy();
      surfaceRef.current = null;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const fit = () => surfaceRef.current?.setView({ stage, composition: { width, height }, width: canvas.clientWidth, height: canvas.clientHeight, ratio: window.devicePixelRatio || 1 });
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(canvas);
    return () => watch.disconnect();
  }, [stage, width, height]);

  useEffect(() => surfaceRef.current?.setMarks(marks), [marks]);
  useEffect(() => surfaceRef.current?.setHidden(hidden), [hidden]);
  // Another tool, or the way out, in the middle of a stroke leaves it.
  useEffect(
    () => () => {
      surfaceRef.current?.cancel();
      barBackRef.current?.();
    },
    [tool, place],
  );

  const at = (e: { clientX: number; clientY: number }) => ({ x: e.clientX - cornerRef.current.x, y: e.clientY - cornerRef.current.y });

  const begin = (e: PointerEvent<HTMLCanvasElement>) => {
    const surface = surfaceRef.current;
    if (!tool || !surface || e.button !== 0 || surface.drawing) return;
    const r = e.currentTarget.getBoundingClientRect();
    cornerRef.current = { x: r.left, y: r.top };
    if (!surface.begin(tool, color, at(e))) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    barBackRef.current = barAside();
    onBegin?.();
  };

  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const surface = surfaceRef.current;
    if (!surface?.drawing) return;
    // A fast hand moves several times for each frame of the screen.
    const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
    surface.move((all.length ? all : [e.nativeEvent]).map(at));
  };

  const end = () => {
    const mark = surfaceRef.current?.end(getPlayhead());
    // Kept first: the bar stays aside for the frame's small picture, without coming back in between.
    if (mark) drawMark({ ...mark, id: crypto.randomUUID() });
    barBackRef.current?.();
  };
  const cancel = () => {
    surfaceRef.current?.cancel();
    barBackRef.current?.();
  };

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={cancel}
      className="absolute inset-0 z-[15] h-full w-full"
      style={{ pointerEvents: tool ? "auto" : "none", touchAction: "none", cursor: tool ? "crosshair" : undefined }}
    />
  );
}
