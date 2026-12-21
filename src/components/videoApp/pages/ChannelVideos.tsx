import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Clapperboard, Ellipsis, ExternalLink, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ContextMenu } from "@/components/video/timeline/TimelineMenus";
import { getLanguage, useTranslations, type Translations } from "@/lib/i18n";
import { openExternalUrl } from "@/lib/openExternal";
import { publicMoment } from "@/lib/video/channelMemory";
import type { YouTubeVideo } from "@/lib/video/channelYouTube";
import { videoFrame, type PublishPackage } from "@/lib/video/publishApi";
import { openPublishReview } from "@/lib/video/publishReview";
import { cn } from "@/lib/utils";

const dateText = (at: number | string) => new Date(at).toLocaleString(getLanguage(), { dateStyle: "medium", timeStyle: "short" });

/** Where the video is, in a line: the first thing to know of it. */
function statusText(p: PublishPackage, t: Translations["videoApp"]): string {
  const moment = publicMoment(p);
  if (p.status === "uploading") return t.chUploading;
  if (p.status === "failed") return t.chFailed;
  if (p.status === "unconfirmed") return t.chUnconfirmed;
  if (p.status === "uploaded") return moment && Date.parse(moment) > Date.now() ? t.chGoesOut.replace("{date}", dateText(moment)) : t.chUploaded.replace("{date}", dateText(p.uploadedAt ?? p.updatedAt));
  return moment ? t.chPlannedFor.replace("{date}", dateText(moment)) : t.chDraft;
}

/** A picture of each video, one at a time: each is ffmpeg opening a file. */
function usePictures(workspace: string, videos: PublishPackage[]): Record<string, string> {
  const [pictures, setPictures] = useState<Record<string, string>>({});
  const wanted = videos.map((v) => v.videoPath).join("\n");
  useEffect(() => {
    let gone = false;
    void (async () => {
      for (const path of new Set(wanted.split("\n"))) {
        // A video that was moved or deleted has none: its icon stays.
        const frame = await videoFrame(workspace, path).catch(() => null);
        if (gone) return;
        if (frame) setPictures((now) => ({ ...now, [path]: convertFileSrc(frame) }));
      }
    })();
    return () => {
      gone = true;
    };
  }, [workspace, wanted]);
  return pictures;
}

/** Videos prepared for YouTube, or there already. `totals`: YouTube's numbers of one, as they come. */
export function ChannelVideos({ workspace, videos, totals, onRemove }: { workspace: string; videos: PublishPackage[]; totals?: (p: PublishPackage) => YouTubeVideo["now"] | undefined; onRemove: (p: PublishPackage) => void }) {
  const t = useTranslations().videoApp;
  const pictures = usePictures(workspace, videos);
  const [menu, setMenu] = useState<{ video: PublishPackage; x: number; y: number } | null>(null);
  const number = (n: number) => n.toLocaleString(getLanguage());
  return (
    <>
      <ul className="overflow-hidden rounded-[8px] border border-bg-300 bg-bg-100">
        {videos.map((p) => {
          const now = totals?.(p);
          const title = p.title || t.untitled;
          const open = menu?.video.id === p.id;
          const review = () => openPublishReview({ workspace, id: p.id });
          const said = now && [now.views !== undefined && t.chViews.replace("{n}", number(now.views)), now.likes !== undefined && t.chLikes.replace("{n}", number(now.likes)), now.comments !== undefined && t.chComments.replace("{n}", number(now.comments))].filter(Boolean).join(" · ");
          return (
            <li
              key={p.id}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ video: p, x: e.clientX, y: e.clientY });
              }}
              className="flex items-center gap-3 border-b border-bg-300 px-3 py-2.5 last:border-b-0 hover:bg-bg-200/50"
            >
              <span className="flex h-14 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[4px] bg-bg-200">
                {pictures[p.videoPath] ? <img src={pictures[p.videoPath]} alt="" draggable={false} className="h-full w-full object-cover" /> : <Clapperboard aria-hidden className="h-4 w-4 text-text-400" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium leading-[18px] text-text-100">{title}</span>
                <span className={cn("mt-0.5 block truncate text-[12px] leading-4", p.status === "failed" ? "text-danger" : p.status === "unconfirmed" ? "text-warning" : "text-text-400")}>{statusText(p, t)}</span>
                {said && <span className="mt-0.5 block truncate text-[12px] leading-4 tabular-nums text-text-300">{said}</span>}
              </span>
              {p.status === "uploaded" && p.videoId ? (
                <Button onClick={() => openExternalUrl(`https://youtu.be/${p.videoId}`)}>
                  <ExternalLink className="h-3.5 w-3.5" />
                  {t.chWatch}
                </Button>
              ) : (
                <Button onClick={review}>{t.chReview}</Button>
              )}
              <Button
                variant="ghost"
                icon
                aria-label={t.chOptions.replace("{title}", title)}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ video: p, x: r.right - 200, y: r.bottom + 4 });
                }}
              >
                <Ellipsis className="h-4 w-4" />
              </Button>
            </li>
          );
        })}
      </ul>
      {menu &&
        createPortal(
          <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[{ label: t.chRemove, icon: Trash2, danger: true, disabled: menu.video.status === "uploading", onSelect: () => onRemove(menu.video) }]} />,
          document.body,
        )}
    </>
  );
}
