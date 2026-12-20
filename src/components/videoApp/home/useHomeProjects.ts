import { useCallback, useEffect, useRef, useState } from "react";
import type { ThumbUpdates } from "@/components/video/ProjectPicker";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { listProjects, onThumbnailReady, type VideoProjectInfo } from "@/lib/video/videoApi";

/** The folder's video projects, as the Video view lists them, with the posters that render after
 *  the list answers. */
export function useHomeProjects(workspace: string | null) {
  const t = useTranslations().videoPanel;
  const [projects, setProjects] = useState<VideoProjectInfo[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thumbs, setThumbs] = useState<ThumbUpdates>({});

  useEffect(() => {
    let cancelled = false;
    let off: (() => void) | undefined;
    void onThumbnailReady(({ slug, path }) =>
      setThumbs((cur) => ({ ...cur, [slug]: { path, version: (cur[slug]?.version ?? 0) + 1 } })),
    ).then((un) => {
      if (cancelled) un();
      else off = un;
    }, () => {});
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  // A reload pressed while one is running: only the newest answer counts.
  const seqRef = useRef(0);
  const refresh = useCallback(async () => {
    if (!workspace) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    await listProjects(workspace)
      .then((list) => {
        if (seq === seqRef.current) setProjects(list);
      })
      .catch((e: unknown) => {
        if (seq !== seqRef.current) return;
        setError(t.loadFailed.replace("{error}", describeError(e, getTranslations(getLanguage()))));
        setProjects((cur) => cur ?? []);
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false);
      });
  }, [workspace, t.loadFailed]);

  useEffect(() => {
    // After the effect, not inside it: refresh sets the loading state right away.
    void Promise.resolve().then(refresh);
  }, [refresh]);

  return { projects, loading, error, thumbs, refresh };
}
