import { useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Clapperboard, Link, Loader2, MonitorPlay, RefreshCw, Upload } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { ConnectYouTubeDialog } from "@/components/video/publish/ConnectYouTubeDialog";
import { publishErrorText } from "@/components/video/publish/publishTexts";
import { ContextMenu } from "@/components/video/timeline/TimelineMenus";
import { relativeTime } from "@/components/video/timecode";
import { useTranslations } from "@/lib/i18n";
import type { YouTubeProblem } from "@/lib/video/channelYouTube";
import { deletePackage, listExports, type PublishPackage } from "@/lib/video/publishApi";
import { inCalendarOrder } from "@/lib/video/publishPlan";
import { openPublishReview } from "@/lib/video/publishReview";
import { disconnectYouTube } from "@/lib/video/youtubeAuth";
import { cn } from "@/lib/utils";
import { SectionHead } from "../home/SectionHead";
import type { PageHost } from "../pageHost";
import { ChannelMemory } from "./ChannelMemory";
import { ChannelVideos } from "./ChannelVideos";
import { PageColumn } from "./PageColumn";
import { useChannel, type Connection } from "./useChannel";

/** How many projects "Publish a video" offers: the last edited. */
const RECENT = 10;

/** "YouTube channel": the connection, the videos prepared and published with YouTube's own numbers, and
 *  what Nyxs remembers of the channel. Uploading is only the publish dialog's, as everywhere. */
export function ChannelPage({ host }: { host: PageHost }) {
  // The channel is the folder's: another folder starts from nothing.
  return <Channel key={host.workspace ?? ""} host={host} />;
}

function Channel({ host }: { host: PageHost }) {
  const all = useTranslations();
  const { videoApp: t, videoPublish: tp, videoPanel } = all;
  const { workspace } = host;
  const channel = useChannel(workspace);
  const { connection, packages, memory, numbers, reading, error, setError, load } = channel;
  const [connecting, setConnecting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [picking, setPicking] = useState<{ x: number; y: number } | null>(null);
  const [removing, setRemoving] = useState<PublishPackage | null>(null);

  const disconnect = () =>
    disconnectYouTube()
      .then(({ told, forgotten }) => {
        const left = [...(told ? [] : [tp.disconnectNote]), ...(forgotten ? [] : [tp.disconnectDataNote])];
        setNote(left.length ? left.join(" ") : null);
        return load();
      })
      .catch((e: unknown) => setError(publishErrorText(e, all)));

  /** The project's newest MP4 in the publish dialog, as its own menu does. */
  const publish = (slug: string, name: string) => {
    if (!workspace) return;
    setNote(null);
    void listExports(workspace, slug).then(
      ([newest]) => {
        if (newest) openPublishReview({ workspace, videoPath: newest.path, project: slug, projectName: name });
        else setNote(`${name}: ${tp.exportFirst}.`);
      },
      (e: unknown) => setError(publishErrorText(e, all)),
    );
  };

  const remove = (p: PublishPackage) => {
    setRemoving(null);
    if (workspace) void deletePackage(workspace, p.id).then(() => load(), (e: unknown) => setError(publishErrorText(e, all)));
  };

  const waiting = inCalendarOrder((packages ?? []).filter((p) => p.status !== "uploaded"));
  const done = (packages ?? []).filter((p) => p.status === "uploaded").sort((a, b) => (b.uploadedAt ?? 0) - (a.uploadedAt ?? 0));
  const data = numbers?.data ?? null;
  const cardOf = new Map(memory?.videos.flatMap((v) => (v.packageId ? [[v.packageId, v.id] as const] : [])));
  const totals = (p: PublishPackage) => data?.videos.find((v) => v.card === cardOf.get(p.id))?.now;
  const projects = host.projects ?? [];

  return (
    <PageColumn
      title={t.navChannel}
      right={
        projects.length > 0 && (
          <Button
            variant="primary"
            aria-haspopup="menu"
            aria-expanded={!!picking}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setPicking({ x: r.left, y: r.bottom + 4 });
            }}
          >
            <Upload className="h-3.5 w-3.5" />
            {t.chPublish}
          </Button>
        )
      }
    >
      <ConnectionCard connection={connection} onConnect={() => setConnecting(true)} onDisconnect={() => void disconnect()} />
      {error && <p role="alert" className="mt-2.5 break-words rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{error}</p>}
      {note && <p role="status" className="mt-2.5 break-words rounded-[6px] bg-bg-200 px-2.5 py-2 text-[12px] text-text-200">{note}</p>}

      {packages === null && !error && workspace ? (
        <Loader2 aria-hidden className="mx-auto my-14 h-5 w-5 animate-spin text-text-400" />
      ) : waiting.length + done.length === 0 ? (
        <div className="mt-8 flex flex-col items-center gap-2 rounded-[8px] border border-dashed border-bg-300 bg-bg-0/60 px-6 py-10 text-center">
          <Clapperboard aria-hidden className="h-6 w-6 text-text-400" />
          <p className="max-w-sm text-[12.5px] leading-relaxed text-text-400">{t.chNoVideos}</p>
        </div>
      ) : (
        <>
          {waiting.length > 0 && workspace && (
            <section aria-labelledby="video-channel-waiting" className="mt-8">
              <SectionHead id="video-channel-waiting" title={t.chWaiting} />
              <ChannelVideos workspace={workspace} videos={waiting} onRemove={setRemoving} />
            </section>
          )}
          {done.length > 0 && workspace && (
            <section aria-labelledby="video-channel-done" className="mt-8">
              <SectionHead
                id="video-channel-done"
                title={t.chDone}
                right={
                  connection.state === "ready" && (
                    <>
                      {data && <span className="text-[11.5px] text-text-400">{t.chReadAt.replace("{when}", relativeTime(data.readAt))}</span>}
                      <Button variant="ghost" icon onClick={() => void load(true)} disabled={reading} aria-label={t.chRefresh}>
                        <RefreshCw className={cn("h-3.5 w-3.5", reading && "animate-spin")} />
                      </Button>
                    </>
                  )
                }
              />
              {connection.state === "ready" && numbers?.problem && <p role="status" className="mb-2.5 text-[12px] text-warning">{problemText(numbers.problem.problem, t)}</p>}
              <ChannelVideos workspace={workspace} videos={done} totals={totals} onRemove={setRemoving} />
            </section>
          )}
        </>
      )}
      {memory && <ChannelMemory memory={memory} />}

      {picking &&
        createPortal(
          <ContextMenu
            x={picking.x}
            y={picking.y}
            onClose={() => setPicking(null)}
            items={projects.slice(0, RECENT).map((p) => ({ label: p.name, icon: Clapperboard, onSelect: () => publish(p.slug, p.name) }))}
          />,
          document.body,
        )}
      {connecting && (
        <ConnectYouTubeDialog
          onClose={() => setConnecting(false)}
          onConnected={() => {
            setConnecting(false);
            setNote(null);
            void load();
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={t.chRemoveTitle.replace("{title}", removing.title || t.untitled)}
          message={t.chRemoveMessage}
          confirmLabel={videoPanel.removeConfirm}
          cancelLabel={videoPanel.cancel}
          danger
          focusCancel
          onConfirm={() => remove(removing)}
          onCancel={() => setRemoving(null)}
        />
      )}
    </PageColumn>
  );
}

function problemText(problem: YouTubeProblem, t: ReturnType<typeof useTranslations>["videoApp"]): string {
  return problem === "noPermission" ? t.chNoPermission : problem === "turnedOff" ? t.chTurnedOff : t.chNoAnswer;
}

function ConnectionCard({ connection: c, onConnect, onDisconnect }: { connection: Connection; onConnect: () => void; onDisconnect: () => void }) {
  const { videoApp: t, videoPublish: tp } = useTranslations();
  const ready = c.state === "ready" ? c.channel : null;
  return (
    <div className="flex min-h-16 items-center gap-3 rounded-[8px] border border-bg-300 bg-bg-100 px-3.5 py-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-bg-200 text-text-300">
        {ready?.thumbnail ? (
          <img src={ready.thumbnail} alt="" draggable={false} className="h-full w-full object-cover" />
        ) : c.state === "loading" ? (
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
        ) : c.state === "failed" ? (
          <AlertTriangle aria-hidden className="h-4 w-4 text-warning" />
        ) : (
          <MonitorPlay aria-hidden className="h-[18px] w-[18px]" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium text-text-100">{ready ? ready.title : c.state === "loading" ? tp.channelLoading : tp.notConnected}</p>
        {c.state !== "loading" && <p className="mt-0.5 text-[12px] leading-snug text-text-400">{ready ? t.chConnected : c.state === "failed" ? c.error : t.chConnectHint}</p>}
      </div>
      {ready ? (
        <Button variant="ghost" onClick={onDisconnect}>{tp.disconnect}</Button>
      ) : (
        c.state !== "loading" && (
          <Button onClick={onConnect}>
            <Link className="h-3.5 w-3.5" />
            {tp.connect}
          </Button>
        )
      )}
    </div>
  );
}
