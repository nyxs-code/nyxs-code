import { useEffect, useRef, type RefObject } from "react";
import { useTranslations } from "@/lib/i18n";
import { useArtifacts } from "@/lib/artifacts/artifactStore";
import { personName, shareMetaOf } from "@/lib/artifacts/shareMeta";
import { currentUserId, useShareLocks, type ShareLock } from "@/lib/artifacts/sharing";

const REGION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The region ids of a part's locks (`region:<part>#<id>`), keeping only well-formed ones. */
export function lockedRegions(locks: ShareLock[], part: string): string[] {
  const prefix = `region:${part}#`;
  return locks.filter((l) => l.target.startsWith(prefix)).map((l) => l.target.slice(prefix.length)).filter((id) => REGION_ID.test(id));
}

/**
 * What the page runs (through its agent bridge, `agent/preview_agent.js`'s `eval`) to outline the
 * locked elements with a label over them. It draws in a layer of its own outside `<body>`, so the
 * page's HTML is never changed, and keeps it in step with the layout. Ids and label go in as JSON.
 */
export function lockOverlayScript(regions: string[], label: string): string {
  return `(function(R,L){var id='__nyxs_share_locks';var old=document.getElementById(id);if(old)old.remove();if(window.__nyxsShareLocks)clearInterval(window.__nyxsShareLocks);if(!R.length)return 'none';var box=document.createElement('div');box.id=id;box.setAttribute('data-nyxs-overlay','');box.setAttribute('aria-hidden','true');box.style.cssText='position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483646';document.documentElement.appendChild(box);var last='';function draw(){var rects=R.map(function(r){var el=document.querySelector('[data-nyxs-part="'+r+'"]');if(!el)return null;var b=el.getBoundingClientRect();return [b.left+scrollX,b.top+scrollY,b.width,b.height];}).filter(Boolean);var sig=JSON.stringify(rects);if(sig===last)return;last=sig;box.textContent='';rects.forEach(function(b){var f=document.createElement('div');f.style.cssText='position:absolute;box-sizing:border-box;border:1.5px dashed #c2410c;border-radius:4px;background:rgba(194,65,12,.04);left:'+(b[0]-3)+'px;top:'+(b[1]-3)+'px;width:'+(b[2]+6)+'px;height:'+(b[3]+6)+'px';var tag=document.createElement('div');tag.textContent=L;tag.style.cssText='position:absolute;left:-1.5px;top:'+(b[1]>26?'-21px':'calc(100% + 3px)')+';font:500 11px/18px system-ui,-apple-system,sans-serif;padding:0 6px;border-radius:4px;background:#c2410c;color:#fff;white-space:nowrap';f.appendChild(tag);box.appendChild(f);});}draw();window.__nyxsShareLocks=setInterval(draw,700);return 'ok';})(${JSON.stringify(regions)},${JSON.stringify(label)})`;
}

/** Outlines a page's locked parts ("Only Ana can edit this part") in its iframe, again after each
 *  load (`loaded` counts them). The frame must be a canvas page, which has the agent bridge. */
export function usePageLockOverlay(frameRef: RefObject<HTMLIFrameElement | null>, regions: string[], label: string, loaded: number): void {
  const key = regions.join(",");
  // A page that never had outlines isn't sent anything.
  const drawn = useRef(false);
  useEffect(() => {
    const win = frameRef.current?.contentWindow;
    if (!win || !loaded) return;
    const ids = key ? key.split(",") : [];
    if (!ids.length && !drawn.current) return;
    drawn.current = ids.length > 0;
    // A sandboxed page has no origin to name: "*", as the panel's other commands to it.
    win.postMessage({ source: "nyxs-agent", id: `share-locks-${loaded}`, cmd: "eval", args: { expression: lockOverlayScript(ids, label) } }, "*");
  }, [frameRef, key, label, loaded]);
}

/** For someone else's shared page in the panel: its parts locked for this user, outlined with
 *  "Only <owner> can edit this part". The owner's own page shows nothing. */
export function useSharedPageLockOverlay(artifactId: string | null | undefined, frameRef: RefObject<HTMLIFrameElement | null>, loaded: number): void {
  const t = useTranslations().artifacts;
  const { artifacts } = useArtifacts();
  const a = artifactId ? artifacts.find((x) => x.id === artifactId) : undefined;
  const meta = a ? shareMetaOf(a) : undefined;
  const others = !!meta && meta.role !== "owner";
  const locks = useShareLocks(others && artifactId ? artifactId : null);
  const me = currentUserId();
  const mine = locks.filter((l) => l.everyone || (me !== null && l.userIds.includes(me)));
  usePageLockOverlay(frameRef, others ? lockedRegions(mine, "page") : [], t.onlyOwnerEdits.replace("{owner}", personName(meta?.owner, t.someone)), loaded);
}
