import { useEffect, useMemo, useRef, useState } from "react";
import { Eye, Loader2, Lock } from "lucide-react";
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { invoke } from "@/lib/ipc";
import { localizedError, useTranslations } from "@/lib/i18n";
import { PREVIEW_ORIGIN } from "@/lib/previewWebview";
import { useUserTheme } from "@/lib/theme";
import { personName } from "@/lib/artifacts/shareMeta";
import type { ArtboardItem, DesignDoc } from "@/lib/artifacts/design/model";
import { fetchInvitePreview, type IncomingInvite, type InvitePreview, type ShareLock } from "@/lib/artifacts/sharing";
import { ArtifactBadge } from "../ArtifactBadge";
import { lockedRegions, usePageLockOverlay } from "./usePageLockOverlay";

/** Where an HTML of the invitation is shown: the preview protocol's mockup store, so it runs on
 *  the preview origin in a sandbox that keeps it off that origin, never with the app's origin
 *  (nyxs-webview-security). `/canvas` adds the page's agent bridge, for the lock outlines. */
async function previewPage(html: string): Promise<string> {
  const id = await invoke<string>("preview_mockup_put", { html, themeCss: "" });
  return `${PREVIEW_ORIGIN}/__nyxs/mockup/${id}/canvas`;
}

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf", mp4: "video/mp4", webm: "video/webm" };
/** The pages may hold this much of inlined pictures; past it they show without them. */
const ASSET_BUDGET = 1_500_000;

/** An artboard's page with its `assets/<name>` pictures inlined, since nothing of the artifact is
 *  on this computer yet. */
function withAssets(html: string, assets: { name: string; base64: string }[]): string {
  let out = html;
  for (const a of assets) {
    const ref = `assets/${a.name}`;
    if (!out.includes(ref)) continue;
    const ext = a.name.split(".").pop()?.toLowerCase() ?? "";
    const next = out.split(ref).join(`data:${MIME[ext] ?? "application/octet-stream"};base64,${a.base64}`);
    if (next.length > ASSET_BUDGET) continue;
    out = next;
  }
  return out;
}

interface ShownBoard {
  board: ArtboardItem;
  src: string;
  locked: boolean;
}

/** The parts a lock list names, for the footer: the whole artifact, artboards by title, or a
 *  count of marked parts. */
function lockedPartsText(t: ReturnType<typeof useTranslations>["artifacts"], locks: ShareLock[], boards: ArtboardItem[]): string | null {
  if (!locks.length) return null;
  if (locks.some((l) => l.target === "artifact")) return t.partWhole;
  const names = locks
    .map((l) => /^part:board:(.+)$/.exec(l.target)?.[1])
    .filter((id): id is string => !!id)
    .map((id) => boards.find((b) => b.id === id || (id === "main" && b.source === "main"))?.title ?? id);
  const regions = locks.filter((l) => l.target.startsWith("region:")).length;
  if (regions) names.push(t.partRegions.replace("{n}", String(regions)));
  return names.length ? names.join(", ") : null;
}

/**
 * The invitation's preview: the artifact as the app draws it (a page in one frame, a design's
 * artboards laid out as on its canvas), read only, with the locked parts marked and who edits
 * them. Decline or Accept and open from here.
 */
export function InvitePreviewDialog({ invite, onClose, onAccept, onDecline }: { invite: IncomingInvite; onClose: () => void; onAccept: () => void; onDecline: () => void }) {
  const t = useTranslations().artifacts;
  const { mode } = useUserTheme();
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<string | null>(null);
  const [boards, setBoards] = useState<ShownBoard[]>([]);
  const [loaded, setLoaded] = useState(0);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const owner = personName(invite.from, t.someone);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const p = await fetchInvitePreview(invite.id);
        if (!alive) return;
        setPreview(p);
        const part = (name: string) => p.parts.find((x) => x.part === name)?.content;
        if (p.kind !== "design") {
          const src = await previewPage(part("page") ?? "");
          if (alive) setPage(src);
          return;
        }
        const doc = JSON.parse(part("design") ?? "{}") as Partial<DesignDoc>;
        const first = doc.pages?.[0];
        const list = (first?.items ?? []).filter((i): i is ArtboardItem => i.kind === "artboard" && !i.frameless);
        const assets = p.parts.filter((x) => x.part.startsWith("asset:")).map((x) => ({ name: x.part.slice(6), base64: x.content }));
        const whole = p.locks.some((l) => l.target === "artifact");
        const shown = await Promise.all(
          list.map(async (b) => {
            const key = b.source === "main" ? "main" : b.id;
            const html = part(`board:${key}`) ?? (b.source === "main" ? part("page") : undefined) ?? "";
            return { board: b, src: await previewPage(withAssets(html, assets)), locked: whole || p.locks.some((l) => l.target === `part:board:${key}`) };
          }),
        );
        if (alive) setBoards(shown);
      } catch (e) {
        if (alive) setError(localizedError(e) || t.previewFailed);
      }
    })();
    return () => {
      alive = false;
    };
  }, [invite.id, t.previewFailed]);

  const regions = useMemo(() => (preview && preview.kind !== "design" ? lockedRegions(preview.locks, "page") : []), [preview]);
  usePageLockOverlay(frameRef, regions, t.onlyOwnerEdits.replace("{owner}", owner), loaded);

  const parts = preview ? lockedPartsText(t, preview.locks, boards.map((b) => b.board)) : null;
  const ready = preview && (preview.kind === "design" ? true : !!page);

  return (
    <Dialog open onClose={onClose} label={invite.artifact.name} className="flex h-[min(88vh,860px)] w-[min(94vw,1200px)] max-w-none flex-col">
      <DialogHeader>
        <ArtifactBadge type={invite.artifact.kind} size={20} />
        <DialogTitle className="truncate">{invite.artifact.name}</DialogTitle>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-bg-200 px-1.5 py-0.5 text-[11.5px] text-text-300">
          <Eye className="h-3 w-3" />
          {t.previewReadOnly}
        </span>
      </DialogHeader>
      <div className="relative mx-4 min-h-0 flex-1 overflow-hidden rounded-[8px] border border-bg-300 bg-bg-200">
        {error ? (
          <p role="alert" className="flex h-full items-center justify-center px-6 text-center text-[13px] text-text-400">
            {error}
          </p>
        ) : !ready ? (
          <p className="flex h-full items-center justify-center gap-2 text-[13px] text-text-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t.previewLoading}
          </p>
        ) : preview.kind === "design" ? (
          <BoardsCanvas boards={boards} lockedLabel={t.onlyOwnerEdits.replace("{owner}", owner)} mode={mode} />
        ) : (
          <iframe
            ref={frameRef}
            src={page ?? undefined}
            title={invite.artifact.name}
            sandbox="allow-scripts allow-forms"
            onLoad={() => setLoaded((n) => n + 1)}
            className="block h-full w-full border-0 bg-white"
            style={{ colorScheme: mode }}
          />
        )}
      </div>
      <DialogFooter>
        {parts && (
          <p className="mr-auto flex min-w-0 items-center gap-1.5 text-[12.5px] text-text-400">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{t.partsOnlyBy.replace("{parts}", parts).replace("{owner}", owner)}</span>
          </p>
        )}
        <Button variant="ghost" onClick={onDecline}>
          {t.decline}
        </Button>
        <Button variant="primary" onClick={onAccept}>
          {t.acceptAndOpen}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** A design's artboards where they sit on its first page, scaled to fit, each one's page in its
 *  own sandboxed frame; a locked one has the lock and who edits it on its title. */
function BoardsCanvas({ boards, lockedLabel, mode }: { boards: ShownBoard[]; lockedLabel: string; mode: "light" | "dark" }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const ro = new ResizeObserver(() => setWidth(box.clientWidth));
    ro.observe(box);
    setWidth(box.clientWidth);
    return () => ro.disconnect();
  }, []);
  if (!boards.length) return <div ref={boxRef} className="h-full" />;
  const PAD = 40;
  const TITLE = 22;
  const x0 = Math.min(...boards.map((b) => b.board.x));
  const y0 = Math.min(...boards.map((b) => b.board.y)) - TITLE;
  const x1 = Math.max(...boards.map((b) => b.board.x + b.board.w));
  const y1 = Math.max(...boards.map((b) => b.board.y + b.board.h));
  const scale = width ? Math.min(1, (width - PAD * 2) / (x1 - x0)) : 0;
  return (
    <div ref={boxRef} className="h-full overflow-auto">
      {scale > 0 && (
        <div className="relative" style={{ width: (x1 - x0) * scale + PAD * 2, height: (y1 - y0) * scale + PAD * 2 }}>
          {boards.map(({ board: b, src, locked }) => (
            <div key={b.id} className="absolute" style={{ left: PAD + (b.x - x0) * scale, top: PAD + (b.y - y0) * scale - TITLE, width: b.w * scale }}>
              <div className="flex h-[22px] items-center gap-1 truncate text-[12px] text-text-300">
                {locked && <Lock className="h-3 w-3 shrink-0" aria-label={lockedLabel} />}
                <span className="truncate">{b.title}</span>
              </div>
              <div className={locked ? "rounded-[2px] ring-2 ring-[#c2410c]/70" : undefined} style={{ width: b.w * scale, height: b.h * scale, overflow: "hidden" }} data-tooltip={locked ? lockedLabel : undefined}>
                <iframe
                  src={src}
                  title={b.title}
                  sandbox="allow-scripts allow-forms"
                  tabIndex={-1}
                  className="pointer-events-none block origin-top-left border-0 bg-white"
                  style={{ width: b.w, height: b.h, transform: `scale(${scale})`, colorScheme: mode }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
