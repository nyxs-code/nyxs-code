import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Asset } from "@/lib/video/timelineSchema";
import { withSavedAssets } from "@/lib/video/timelineStore";
import { thumbnails } from "@/lib/video/videoApi";

/** Thumbnails per asset for this run of the app; the backend caches them on disk too. */
const thumbCache = new Map<string, string | null>();

/** A still of a video or image asset, or null while it loads and for any other kind. */
export function useAssetThumbnail(workspace: string, slug: string, asset: Asset | undefined): string | null {
  const id = asset?.id ?? "";
  const key = `${workspace}|${slug}|${id}`;
  const [fetched, setFetched] = useState<{ key: string; url: string | null } | null>(null);
  const wanted = asset?.kind === "video" || asset?.kind === "image";
  useEffect(() => {
    if (!wanted || thumbCache.has(key)) return;
    let alive = true;
    withSavedAssets(() => thumbnails(workspace, slug, id, 1))
      .then((paths) => {
        const url = paths[0] ? convertFileSrc(paths[0]) : null;
        thumbCache.set(key, url);
        if (alive) setFetched({ key, url });
      })
      .catch(() => thumbCache.set(key, null));
    return () => { alive = false; };
  }, [key, wanted, workspace, slug, id]);
  if (fetched?.key === key) return fetched.url;
  return thumbCache.get(key) ?? null;
}
