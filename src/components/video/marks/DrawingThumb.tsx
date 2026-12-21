import type { DrawnPicture, SentMark, SentShape, VideoDrawing } from "@/lib/video/drawing";

/** Its height, and the widest it gets (16:9). */
const HEIGHT = 18;
const MOST_WIDTH = 32;
/** At this size a mark as thick as on the video can't be seen: it's drawn this thick, as a share of the
 *  shorter side. */
const LINE = 0.072;

/** The frame that was drawn on, in small, with its marks over it. Without its picture, the marks alone. */
export function DrawingThumb({ drawing }: { drawing: VideoDrawing }) {
  const picture: DrawnPicture | undefined = drawing.pictures[0];
  const frame = picture?.frame ?? drawing.marks[0]?.frame;
  const view = picture?.view ?? { x: 0, y: 0, width: drawing.width, height: drawing.height };
  const width = Math.min(MOST_WIDTH, Math.round((HEIGHT * view.width) / view.height));
  const least = Math.min(view.width, view.height);
  return (
    <svg
      aria-hidden
      viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
      width={width}
      height={HEIGHT}
      preserveAspectRatio="xMidYMid slice"
      className="shrink-0 rounded-[3px] bg-black"
    >
      {picture?.dataUrl && <image href={picture.dataUrl} x={view.x} y={view.y} width={view.width} height={view.height} preserveAspectRatio="none" />}
      {drawing.marks.filter((m) => m.frame === frame).map((m) => (
        <SmallMark key={m.n} mark={m} least={least} />
      ))}
    </svg>
  );
}

function SmallMark({ mark, least }: { mark: SentMark; least: number }) {
  const { shape, color } = mark;
  if (shape.kind === "point") return <circle cx={shape.at.x} cy={shape.at.y} r={least * 0.11} fill={color} />;
  const line = { fill: "none", stroke: color, strokeWidth: least * LINE, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  if (shape.kind === "zone") {
    const { x, y, width, height } = shape.box;
    if (!shape.round && !shape.free) return <rect x={x} y={y} width={width} height={height} {...line} />;
    return <ellipse cx={x + width / 2} cy={y + height / 2} rx={width / 2} ry={height / 2} {...line} />;
  }
  return <path d={pathOf(shape, least)} {...line} />;
}

function pathOf(shape: Extract<SentShape, { kind: "arrow" | "line" }>, least: number): string {
  const { from } = shape;
  if (shape.kind === "line") return `M${from.x} ${from.y}L${shape.to.x} ${shape.to.y}`;
  const { tip } = shape;
  const back = Math.atan2(tip.y - from.y, tip.x - from.x) + Math.PI;
  const side = (turn: number) => `${tip.x + least * 0.17 * Math.cos(back + turn)} ${tip.y + least * 0.17 * Math.sin(back + turn)}`;
  return `M${from.x} ${from.y}L${tip.x} ${tip.y}M${side(0.6)}L${tip.x} ${tip.y}L${side(-0.6)}`;
}
