import { useEffect, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { PickedElement } from "@/lib/pickedElement";
import type { ShareLock } from "@/lib/artifacts/sharing";
import { LOCK_PART_EVENT } from "./shareKit";

export interface PageLockPick {
  /** The picker is on to lock a part, not to send an element to the chat. */
  active: boolean;
  /** Where picks go while `active`. */
  take: (el: PickedElement) => void;
  pending: PickedElement | null;
  /** Where the "Lock for" menu opens, on screen: under the element picked. */
  point: { x: number; y: number } | null;
  created: ShareLock | null;
  stop: () => void;
  setCreated: (l: ShareLock | null) => void;
}

/** "Lock a part" of a page's panel: the header's event turns the panel's element picker on, the
 *  element picked waits for "Lock for…" instead of going to the chat. */
export function usePageLockPick(
  artifactId: string | null,
  picking: boolean,
  setPicking: Dispatch<SetStateAction<boolean>>,
  contentRef: RefObject<HTMLDivElement | null>,
): PageLockPick {
  const [active, setActive] = useState(false);
  const [pending, setPending] = useState<PickedElement | null>(null);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [created, setCreated] = useState<ShareLock | null>(null);
  useEffect(() => {
    if (!artifactId) return;
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== artifactId) return;
      setPending(null);
      setCreated(null);
      setActive(true);
      setPicking(true);
    };
    window.addEventListener(LOCK_PART_EVENT, on);
    return () => window.removeEventListener(LOCK_PART_EVENT, on);
  }, [artifactId, setPicking]);
  // The picker closed (Escape, its button) before anything was picked: nothing to lock.
  const [wasPicking, setWasPicking] = useState(picking);
  if (picking !== wasPicking) {
    setWasPicking(picking);
    if (!picking && active && !pending) setActive(false);
  }
  return {
    active,
    take: (el) => {
      // Measured at the pick, not while rendering: the panel's box is read from a ref.
      const box = contentRef.current?.getBoundingClientRect();
      const r = el.rect;
      setPoint({ x: (box?.left ?? 0) + (r ? r.x : 16), y: (box?.top ?? 0) + (r ? r.y + r.height + 4 : 16) });
      setPending(el);
    },
    pending,
    point,
    created,
    setCreated,
    stop: () => {
      setActive(false);
      setPending(null);
      setPoint(null);
      setCreated(null);
      setPicking(false);
    },
  };
}
