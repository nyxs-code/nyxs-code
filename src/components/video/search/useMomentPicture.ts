import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Asset } from "@/lib/video/timelineSchema";
import { assetFrame } from "@/lib/video/videoApi";
import { useAssetThumbnail } from "../useAssetThumbnail";

const pictures = new Map<string, string>();
/** A page of results asks for a dozen at once: taken two at a time, the player doesn't notice. */
const AT_ONCE = 2;
const line: (() => Promise<void>)[] = [];
let busy = 0;

function next(): void {
  while (busy < AT_ONCE && line.length) {
    busy++;
    void line.shift()!().finally(() => {
      busy--;
      next();
    });
  }
}

/** What a file shows at a moment; its usual picture until that one comes. */
export function useMomentPicture(workspace: string, slug: string, asset: Asset, secs: number): string | null {
  const usual = useAssetThumbnail(workspace, slug, asset);
  const at = Math.round(secs * 4) / 4;
  const key = `${workspace}|${slug}|${asset.id}|${asset.src}|${at}`;
  const [made, setMade] = useState<{ key: string; url: string } | null>(null);
  const wanted = asset.kind === "video" && at > 0;
  const { id } = asset;
  useEffect(() => {
    if (!wanted || pictures.has(key)) return;
    let alive = true;
    line.push(async () => {
      // Typing on leaves behind rows nobody sees any more.
      if (!alive) return;
      const url = await assetFrame(workspace, slug, id, at, true).then(convertFileSrc, () => null);
      if (!url) return;
      pictures.set(key, url);
      if (alive) setMade({ key, url });
    });
    next();
    return () => {
      alive = false;
    };
  }, [workspace, slug, id, at, key, wanted]);
  return (made?.key === key ? made.url : pictures.get(key)) ?? usual;
}
