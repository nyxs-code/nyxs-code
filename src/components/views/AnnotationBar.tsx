import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useTranslations } from "@/lib/i18n";
import { ANNOT_COLORS, ANNOT_WIDTHS, type AnnotShape, type AnnotTool } from "@/lib/annotations";
import { Check } from "@/components/artifacts/design/claudeIconsBasic";
import { ArrowIcon, CloseIcon, CursorIcon, EllipseIcon, LineIcon, PenIcon, RectangleIcon, RedoIcon, StepIcon, TextIcon, TrashIcon, UndoIcon } from "@/components/ui/tool-icons";
import { ACTIVE_TOOL } from "@/lib/uiClasses";

const SHAPE_ICONS: Record<AnnotShape, typeof LineIcon> = {
  line: LineIcon,
  arrow: ArrowIcon,
  rect: RectangleIcon,
  ellipse: EllipseIcon,
  step: StepIcon,
};

function ShapeIcon({ shape, className }: { shape: AnnotShape; className?: string }) {
  const Icon = SHAPE_ICONS[shape];
  return <Icon className={className} />;
}

const SHAPES: AnnotShape[] = ["line", "arrow", "rect", "ellipse", "step"];

type Menu = "shape" | "color" | "width";

/** A toolbar button with its tooltip drawn by hand: over a website the app's shared tooltip
 *  would sit behind the native page, while this one opens a hole in it (data-webview-hole). */
function BarButton({
  label,
  active,
  open,
  disabled,
  tip,
  onClick,
  children,
  className,
}: {
  label: string;
  active?: boolean;
  /** Its menu is open: shaded grey, not marked as the current tool. */
  open?: boolean;
  disabled?: boolean;
  /** False while a menu is open, so the tooltip never covers it. */
  tip: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  const [hover, setHover] = useState(false);
  return (
    <div className="relative" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        aria-pressed={active}
        className={cn(
          "inline-flex size-7 items-center justify-center rounded-[6px] transition-colors disabled:opacity-35 disabled:cursor-default",
          active
            ? ACTIVE_TOOL
            : cn("text-text-200 enabled:hover:bg-bg-200 enabled:hover:text-text-100", open && "bg-bg-200 text-text-100"),
          className,
        )}
      >
        {children}
      </button>
      {hover && tip && !disabled && (
        <span
          role="tooltip"
          data-webview-hole
          className="app-tooltip pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 whitespace-nowrap px-2.5 py-1.5 text-[12px] shadow-xl z-50"
        >
          {label}
        </span>
      )}
    </div>
  );
}

function MenuPanel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-mod-menu
      role="menu"
      data-webview-hole
      className={cn("absolute bottom-full mb-2 z-50 rounded-lg border border-bg-300 bg-bg-100 shadow-lg p-1", className)}
    >
      {children}
    </div>
  );
}

const menuRow = "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13px] text-text-100 hover:bg-bg-200 transition-colors text-left";

/** The browser's annotation toolbar, floating at the bottom of the page while the element
 *  picker is on: pick an element, draw (pen, shapes, steps), write, then add the annotated
 *  screenshot to the chat. The color and the width show only with a drawing tool in hand, and
 *  undo and redo once something is drawn. Over a video (`inSight`), the shapes and the colors are
 *  buttons of the bar instead of menus. */
export function AnnotationBar({
  tool,
  shape,
  color,
  width,
  canUndo,
  canRedo,
  canClear,
  onTool,
  onShape,
  onColor,
  onWidth,
  onUndo,
  onRedo,
  onClear,
  onAddToChat,
  onClose,
  pageTools = true,
  addLabel,
  inSight,
}: {
  /** The tool lit up; null when the arrow has stopped after a pick and none is in use. */
  tool: AnnotTool | null;
  shape: AnnotShape;
  color: string;
  /** Without it and `onWidth` there is no choice of width. */
  width?: number;
  canUndo: boolean;
  canRedo?: boolean;
  canClear: boolean;
  onTool: (tool: AnnotTool) => void;
  onShape: (shape: AnnotShape) => void;
  onColor: (color: string) => void;
  onWidth?: (width: number) => void;
  onUndo: () => void;
  onRedo?: () => void;
  onClear: () => void;
  onAddToChat: () => void;
  /** Left out when the send button is also the way out. */
  onClose?: () => void;
  /** The element picker and text, which only work on a page; off over an image (ImageAnnotator). */
  pageTools?: boolean;
  /** The send button's text, when it isn't "Add to chat". */
  addLabel?: string;
  /** Few enough to be in the bar, not in a menu: these shapes, then the pen, and these colors. */
  inSight?: { shapes: readonly AnnotShape[]; colors: readonly string[] };
}) {
  const t = useTranslations().views;
  const [menu, setMenu] = useState<Menu | null>(null);
  const toggle = (m: Menu) => setMenu((cur) => (cur === m ? null : m));
  const rootRef = useRef<HTMLDivElement>(null);
  // A click on the page goes to the page (the app only sees its window lose focus), and a click
  // elsewhere in the app lands outside the bar: both close an open menu.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const outside = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) close(); };
    window.addEventListener("blur", close);
    document.addEventListener("mousedown", outside);
    return () => { window.removeEventListener("blur", close); document.removeEventListener("mousedown", outside); };
  }, [menu]);
  const tip = menu === null;
  const shapeLabel: Record<AnnotShape, string> = {
    line: t.annotLine,
    arrow: t.annotArrow,
    rect: t.annotRect,
    ellipse: t.annotEllipse,
    step: t.annotStep,
  };
  const isShape = !!tool && (SHAPES as string[]).includes(tool);
  const drawing = tool !== null && tool !== "select";
  const pen = (
    <BarButton label={t.annotPen} active={tool === "pen"} tip={tip} onClick={() => { setMenu(null); onTool("pen"); }}>
      <PenIcon className="w-4 h-4" />
    </BarButton>
  );
  const undo = (
    <BarButton label={t.annotUndo} disabled={!canUndo} tip={tip} onClick={() => { setMenu(null); onUndo(); }}>
      <UndoIcon className="size-4" />
    </BarButton>
  );
  const gap = <span className="mx-1 h-4 w-px shrink-0 bg-bg-300" />;

  return (
    <div
      ref={rootRef}
      data-webview-hole
      onKeyDown={(e) => { if (e.key === "Escape") setMenu(null); }}
      className={cn("flex items-center gap-1 rounded-[8px] border border-bg-300 bg-bg-100 p-1 shadow-lg", inSight ? "max-w-full flex-wrap justify-center" : "w-max")}
    >
      {pageTools && (
        <BarButton label={t.selectElement} active={tool === "select"} tip={tip} onClick={() => { setMenu(null); onTool("select"); }}>
          <CursorIcon className="size-4" filled={tool === "select"} />
        </BarButton>
      )}
      {inSight?.shapes.map((s) => (
        <BarButton key={s} label={shapeLabel[s]} active={tool === s} tip={tip} onClick={() => { onShape(s); onTool(s); }}>
          <ShapeIcon shape={s} className="w-4 h-4" />
        </BarButton>
      ))}
      {pen}
      {inSight && (
        <>
          {gap}
          {inSight.colors.map((c, i) => (
            <button key={c} type="button" aria-label={`${t.annotColor} ${i + 1}`} aria-pressed={c === color} onClick={() => onColor(c)} className="group/color flex h-7 w-6 items-center justify-center rounded-[6px]">
              <span className={cn("size-3.5 rounded-full border border-black/20 transition-transform", c === color ? "outline-2 outline-offset-2 outline-accent" : "group-hover/color:scale-110")} style={{ background: c }} />
            </button>
          ))}
          {gap}
          {undo}
        </>
      )}
      {!inSight && <div className="relative">
        <BarButton label={t.annotShapes} active={isShape} tip={tip} onClick={() => { onTool(shape); toggle("shape"); }}>
          <ShapeIcon shape={shape} className="w-4 h-4" />
        </BarButton>
        {menu === "shape" && (
          <MenuPanel className="left-1/2 -translate-x-1/2 w-40">
            {SHAPES.map((s) => (
              <button key={s} type="button" role="menuitem" className={menuRow} onClick={() => { onShape(s); onTool(s); setMenu(null); }}>
                <ShapeIcon shape={s} className="w-4 h-4 shrink-0 text-text-300" />
                {shapeLabel[s]}
              </button>
            ))}
          </MenuPanel>
        )}
      </div>}
      {pageTools && (
        <BarButton label={t.annotText} active={tool === "text"} tip={tip} onClick={() => { setMenu(null); onTool("text"); }}>
          <TextIcon className="w-4 h-4" />
        </BarButton>
      )}
      {drawing && !inSight && (
        <>
          <div className="relative">
            <BarButton label={t.annotColor} tip={tip} open={menu === "color"} onClick={() => toggle("color")}>
              <span className="w-3.5 h-3.5 rounded-full border border-black/15" style={{ background: color }} />
            </BarButton>
            {menu === "color" && (
              <MenuPanel className="left-1/2 -translate-x-1/2 w-32">
                {ANNOT_COLORS.map((c, i) => (
                  <button
                    key={c}
                    type="button"
                    role="menuitemradio"
                    aria-checked={c === color}
                    aria-label={`${t.annotColor} ${i + 1}`}
                    className={menuRow}
                    onClick={() => { onColor(c); setMenu(null); }}
                  >
                    <span className="w-3.5 h-3.5 rounded-full border border-black/20 shrink-0" style={{ background: c }} />
                    <span className="flex-1" />
                    {c === color && <Check className="w-3.5 h-3.5 text-sky-600 dark:text-sky-300" />}
                  </button>
                ))}
              </MenuPanel>
            )}
          </div>
          {width !== undefined && onWidth && <div className="relative">
            <BarButton label={t.annotWidth} tip={tip} open={menu === "width"} onClick={() => toggle("width")}>
              <span className="w-5 rounded-full bg-current" style={{ height: Math.max(2, Math.round(width / 1.6)) }} />
            </BarButton>
            {menu === "width" && (
              <MenuPanel className="left-1/2 -translate-x-1/2 w-32">
                {ANNOT_WIDTHS.map((w, i) => (
                  <button
                    key={w}
                    type="button"
                    role="menuitemradio"
                    aria-checked={w === width}
                    aria-label={`${t.annotWidth} ${i + 1}`}
                    className={menuRow}
                    onClick={() => { onWidth(w); setMenu(null); }}
                  >
                    <span className="w-6 rounded-full bg-text-100 shrink-0" style={{ height: Math.max(2, Math.round(w / 1.6)) }} />
                    <span className="flex-1" />
                    {w === width && <Check className="w-3.5 h-3.5 text-sky-600 dark:text-sky-300" />}
                  </button>
                ))}
              </MenuPanel>
            )}
          </div>}
        </>
      )}
      {!inSight && (canUndo || canRedo) && (
        <>
          {undo}
          {onRedo && (
            <BarButton label={t.annotRedo} disabled={!canRedo} tip={tip} onClick={() => { setMenu(null); onRedo(); }}>
              <RedoIcon className="size-4" />
            </BarButton>
          )}
        </>
      )}
      <BarButton label={t.annotClear} disabled={!canClear} tip={tip} onClick={() => { setMenu(null); onClear(); }}>
        <TrashIcon className="w-4 h-4" />
      </BarButton>
      <button
        type="button"
        onClick={() => { setMenu(null); onAddToChat(); }}
        className={cn(
          "h-7 px-2.5 rounded-[6px] text-[13px] whitespace-nowrap transition-colors",
          // Quiet until there is a drawing to send; without one it adds the page as it is.
          canClear || inSight
            ? "bg-[#1a1a19] text-white hover:bg-black dark:bg-text-100 dark:text-bg-0 dark:hover:bg-white"
            : "bg-text-100/5 text-text-300 hover:bg-text-100/10 hover:text-text-100",
        )}
      >
        {addLabel ?? t.annotAddToChat}
      </button>
      {onClose && (
        <BarButton label={t.annotClose} tip={tip} onClick={() => { setMenu(null); onClose(); }}>
          <CloseIcon className="w-4 h-4" />
        </BarButton>
      )}
    </div>
  );
}
