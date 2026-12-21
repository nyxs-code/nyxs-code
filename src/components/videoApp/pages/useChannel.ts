import { useCallback, useEffect, useRef, useState } from "react";
import { publishErrorText } from "@/components/video/publish/publishTexts";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { loadMemory, type Memory } from "@/lib/video/channelMemory";
import { youtubeNow, type RefreshResult } from "@/lib/video/channelYouTube";
import { listPackages, onPackageSaved, type PublishPackage } from "@/lib/video/publishApi";
import { usePublishReview } from "@/lib/video/publishReview";
import { isYouTubeConnected, youtubeChannel, type YouTubeChannel } from "@/lib/video/youtubeAuth";

export type Connection = { state: "loading" } | { state: "none" } | { state: "failed"; error: string } | { state: "ready"; channel: YouTubeChannel };

const errText = (e: unknown) => publishErrorText(e, getTranslations(getLanguage()));

/** What the Channel page shows: the connection, the videos prepared and published, what the channel
 *  remembers and YouTube's numbers. Read again when the publish dialog closes or a video is saved. */
export function useChannel(workspace: string | null) {
  const [connection, setConnection] = useState<Connection>({ state: "loading" });
  const [packages, setPackages] = useState<PublishPackage[] | null>(null);
  const [memory, setMemory] = useState<Memory | null>(null);
  const [numbers, setNumbers] = useState<RefreshResult | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Another folder, or a newer question: what an older one answers doesn't count.
  const asked = useRef(0);
  const load = useCallback(
    async (again = false) => {
      const mine = ++asked.current;
      const now = () => mine === asked.current;
      void isYouTubeConnected()
        .then(async (yes): Promise<Connection> => (yes ? { state: "ready", channel: await youtubeChannel() } : { state: "none" }))
        .catch((e: unknown): Connection => ({ state: "failed", error: errText(e) }))
        .then((next) => {
          if (now()) setConnection(next);
        });
      if (!workspace) return;
      const failed = (e: unknown) => {
        if (now()) setError(errText(e));
      };
      const list = listPackages(workspace).then((l) => {
        if (now()) setPackages(l);
      });
      const known = loadMemory(workspace).then(async (m) => {
        if (!now()) return;
        setMemory(m);
        // YouTube has nothing to say of a channel without videos there.
        if (!m.videos.some((v) => v.videoId)) return;
        setReading(true);
        const r = await youtubeNow(workspace, m, again);
        if (now()) setNumbers(r);
      });
      await Promise.all([list.catch(failed), known.catch(failed)]);
      if (now()) setReading(false);
    },
    [workspace],
  );

  const reviewing = !!usePublishReview();
  useEffect(() => {
    if (!reviewing) void Promise.resolve().then(() => load());
  }, [reviewing, load]);
  useEffect(() => onPackageSaved((ws) => (ws === workspace ? load() : undefined)), [workspace, load]);

  return { connection, packages, memory, numbers, reading, error, setError, load };
}
