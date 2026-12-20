import { useEffect, useRef, useState, type ReactNode } from "react";
import { Camera, Mic, Monitor, Plus, Square, X, type LucideIcon } from "lucide-react";
import { deviceOptions, useAudioDevices } from "@/lib/audioDevices";
import { getLanguage, useTranslations } from "@/lib/i18n";
import { deviceAllowed, openCameraSettings, openMicSettings } from "@/lib/micAccess";
import { cn } from "@/lib/utils";
import {
  canRecord,
  cancelRecording,
  dismissRecord,
  leavePanel,
  liveRecording,
  openMeter,
  recoverRecording,
  startRecording,
  stopRecording,
  useRecorder,
  type RecordKind,
  type RecordOptions,
  type RecordProblem,
} from "@/lib/video/recorder";
import { getPlayhead, subscribePlayhead, timelineActions, useTimelineStore } from "@/lib/video/timelineStore";
import { isUserPress } from "@/lib/video/userPress";
import { recordDiscard, recordingsLeft, type RecordingLeft } from "@/lib/video/videoApi";
import { SettingSelect } from "@/components/settings/SettingSelect";
import { Button } from "@/components/ui/button";
import { Toggle } from "../inspector/fields";
import { PanelHeader } from "../library/PanelChrome";
import { formatClock, formatDuration } from "../timecode";
import { LevelBar } from "./LevelBar";
import { closeRecordPanel, showRecordKind, useRecordPanel } from "./recordPanelState";
import { useElapsed } from "./useElapsed";

const KINDS: { id: RecordKind; icon: LucideIcon }[] = [
  { id: "voice", icon: Mic },
  { id: "screen", icon: Monitor },
  { id: "camera", icon: Camera },
];

const WELL = "rounded-[6px] bg-[var(--studio-well,var(--bg-0))]";
const NOTE = "text-[11.5px] leading-[16px] text-text-300";
const NO_MIC = "none";

const OPTIONS_KEY = "nyxs.video.record";
const USUAL: RecordOptions = { silence: true, countdown: true, mic: true, system: false };

function keptOptions(): RecordOptions {
  try {
    return { ...USUAL, ...(JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") as Partial<RecordOptions>) };
  } catch {
    return USUAL;
  }
}

/** The playhead's second, as a clock: it only draws again when that changes. */
function usePlayheadClock(fps: number): string {
  const [clock, setClock] = useState(() => formatClock(getPlayhead(), fps));
  useEffect(() => subscribePlayhead((frame) => setClock(formatClock(frame, fps))), [fps]);
  return clock;
}

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-2 py-0.5">
      <span className="text-[12px] leading-tight text-text-200">{label}</span>
      <Toggle label={label} on={on} onChange={onChange} />
    </div>
  );
}

/** Oneself, as in a mirror. */
function Picture({ stream, label }: { stream: MediaStream; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} aria-label={label} autoPlay muted playsInline className={cn(WELL, "aspect-video w-full -scale-x-100 object-cover")} />;
}

/** Records the user's voice, the screen or the camera, in the place of the project's media. */
export function RecordPanel({ workspace, slug }: { workspace: string; slug: string }) {
  const t = useTranslations().videoRecord;
  const { kind: chosen } = useRecordPanel();
  const s = useRecorder();
  const busy = s.phase !== "idle";
  const kind = busy ? s.kind : chosen;
  const fps = useTimelineStore((st) => st.timeline?.compositions.find((c) => c.id === st.compositionId)?.fps ?? 30);
  const ready = useTimelineStore((st) => st.status === "ready" && !!st.timeline && !st.viewing);
  const clock = usePlayheadClock(fps);
  const elapsed = useElapsed();
  const mics = useAudioDevices("audioinput");
  const { refresh } = mics;
  const [options, setOptions] = useState(keptOptions);
  const [left, setLeft] = useState<RecordingLeft[]>([]);
  const [asks, setAsks] = useState(false);

  const change = (patch: Partial<RecordOptions>) => {
    const next = { ...options, ...patch };
    setOptions(next);
    try {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(next));
    } catch {
      // Without storage they last until the panel closes.
    }
  };

  const wantsMic = kind === "voice" || options.mic;
  // The level shows before recording once the microphone is allowed; opening the panel asks for nothing.
  useEffect(() => {
    if (busy) return;
    if (wantsMic) void openMeter();
    return leavePanel;
  }, [busy, wantsMic, mics.value]);

  useEffect(() => {
    if (busy) return;
    let live = true;
    void deviceAllowed(kind === "camera" ? "camera" : "microphone").then((ok) => live && setAsks(!ok));
    // The names of the microphones are known once one was opened.
    void refresh();
    return () => {
      live = false;
    };
  }, [busy, kind, refresh]);

  useEffect(() => {
    if (busy) return;
    let live = true;
    void recordingsLeft(workspace, slug, liveRecording()).then((list) => live && setLeft(list), () => undefined);
    return () => {
      live = false;
    };
  }, [busy, workspace, slug, s.thrown]);

  // Closing it lets go of everything: what is being recorded is saved.
  const close = () => {
    void stopRecording();
    closeRecordPanel();
  };

  const header = (
    <PanelHeader title={t.record}>
      <button type="button" aria-label={t.close} onClick={close} className="flex h-7 w-7 items-center justify-center rounded-[6px] text-text-300 hover:bg-bg-200 hover:text-text-100">
        <X className="h-3.5 w-3.5" />
      </button>
    </PanelHeader>
  );

  const name = (k: RecordKind) => t[k];
  const tabs = (
    <div role="tablist" className={cn(WELL, "flex h-8 shrink-0 gap-0.5 p-[3px]")}>
      {KINDS.map(({ id, icon: Icon }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={kind === id}
          disabled={busy && kind !== id}
          onClick={() => showRecordKind(id)}
          className={cn(
            "flex min-w-0 flex-auto items-center justify-center gap-1.5 rounded-[4px] px-1 text-[12px] font-medium transition-colors disabled:opacity-40",
            kind === id ? "bg-bg-200 text-text-100" : "text-text-300 hover:text-text-100",
          )}
        >
          <Icon className="hidden h-3.5 w-3.5 shrink-0 @[230px]:block" />
          <span className="truncate">{name(id)}</span>
        </button>
      ))}
    </div>
  );

  const page = (body: ReactNode, foot?: ReactNode) => (
    <div className="@container flex h-full min-h-0 flex-col">
      {header}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-3 custom-scrollbar">
        {tabs}
        {body}
      </div>
      {foot && <div className="shrink-0 px-3 pb-3">{foot}</div>}
    </div>
  );

  if (busy) {
    const recording = s.phase === "recording";
    return page(
      <div className="flex flex-1 flex-col items-center justify-center gap-3 py-3 text-center">
        {s.picture && <Picture stream={s.picture} label={t.yourCamera} />}
        {s.phase === "counting" ? (
          <p role="timer" className="text-[44px] font-semibold leading-none tabular-nums text-text-100">{s.count}</p>
        ) : recording ? (
          <>
            <span aria-hidden className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600 motion-reduce:animate-none" />
            <p role="timer" className="text-[34px] font-semibold leading-none tabular-nums text-text-100">{elapsed}</p>
          </>
        ) : (
          <p role="status" className="text-[12.5px] text-text-200">{s.phase === "saving" ? t.saving : t.opening}</p>
        )}
        {(recording || s.phase === "counting") && <LevelBar label={t.level} />}
        {recording && <p className={cn(NOTE, "text-balance", s.notice === "low" && "text-warning")}>{s.notice === "low" ? t.low : t.whileHint}</p>}
      </div>,
      s.phase === "saving" ? null : recording ? (
        // In a column too narrow for both, one over the other: Stop is never cut.
        <div className="flex flex-wrap-reverse gap-1.5">
          <Button variant="secondary" className="h-9 flex-[1_1_100px]" onClick={() => void cancelRecording()}>{t.discard}</Button>
          <Button variant="primary" className="h-9 flex-[1_1_100px] font-semibold" onClick={() => void stopRecording()}>
            <Square className="h-2.5 w-2.5 fill-current" />
            {t.stop}
          </Button>
        </div>
      ) : (
        <Button variant="secondary" className="h-9 w-full" onClick={() => void cancelRecording()}>{t.cancel}</Button>
      ),
    );
  }

  const thrown = s.thrown?.workspace === workspace && s.thrown.slug === slug ? s.thrown : null;
  const saved = s.saved?.workspace === workspace && s.saved.slug === slug ? s.saved.asset : null;
  const notice = s.notice && { low: t.low, full: t.full, "device-gone": t.deviceGone, "mic-wanted": t.micWanted }[s.notice];
  const unfinished = left[0];
  const able = canRecord(kind);
  const micRow = (
    <SettingSelect
      pane
      filled
      align="left"
      ariaLabel={t.microphone}
      value={kind !== "voice" && !options.mic ? NO_MIC : mics.value}
      options={[...deviceOptions(mics.devices, t.defaultMic, t.microphone), ...(kind === "voice" ? [] : [{ id: NO_MIC, label: t.noMic }])]}
      onChange={(id) => {
        if (id === NO_MIC) return change({ mic: false });
        if (!options.mic) change({ mic: true });
        mics.choose(id);
      }}
    />
  );

  return page(
    <>
      {unfinished && !thrown && (
        <Notice title={t.leftTitle} text={t.leftDetail.replace("{kind}", name(unfinished.kind)).replace("{time}", formatDuration(unfinished.secs, 1)).replace("{date}", new Date(unfinished.started).toLocaleString(getLanguage(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}>
          <Button
            variant="secondary"
            className="h-7 flex-[1_1_80px] px-2 text-[12px]"
            onClick={() => {
              setLeft((l) => l.slice(1));
              void recordDiscard(workspace, slug, unfinished.id).catch(() => undefined);
            }}
          >
            {t.discard}
          </Button>
          <Button variant="primary" className="h-7 flex-[1_1_80px] px-2 text-[12px]" disabled={!ready} onClick={() => void recoverRecording(workspace, slug, unfinished.id, unfinished.kind)}>{t.recover}</Button>
        </Notice>
      )}
      {thrown && (
        <Notice text={t.thrown}>
          <Button variant="secondary" className="h-7 px-2 text-[12px]" disabled={!ready} onClick={() => void recoverRecording(workspace, slug, thrown.id, thrown.kind)}>{t.recover}</Button>
        </Notice>
      )}
      {notice && <Notice text={notice} />}
      {saved && (
        <Notice text={t.savedInMedia.replace("{name}", saved.name)}>
          <Button
            variant="secondary"
            className="h-7 px-2 text-[12px]"
            onClick={() => {
              timelineActions.placeAsset(saved.id, null, getPlayhead());
              dismissRecord();
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            {t.addAt.replace("{time}", clock)}
          </Button>
        </Notice>
      )}
      {!able ? (
        <p className={cn(WELL, NOTE, "px-3 py-6 text-center")}>{t.notHere}</p>
      ) : (
        <>
          {micRow}
          {wantsMic && <LevelBar label={t.level} />}
          <div>
            {kind === "voice" && <Switch label={t.silence} on={options.silence} onChange={(silence) => change({ silence })} />}
            {kind === "screen" && <Switch label={t.system} on={options.system} onChange={(system) => change({ system })} />}
            <Switch label={t.countdown} on={options.countdown} onChange={(countdown) => change({ countdown })} />
          </div>
          <p className={NOTE}>
            {kind === "voice" ? (options.silence ? t.voiceHint : t.headphones) : kind === "screen" ? t.screenHint : t.cameraHint}
            {asks && kind !== "screen" && ` ${t.permissionHint}`}
          </p>
          {s.problem && <Problem problem={s.problem} />}
        </>
      )}
    </>,
    able && (
      <Button variant="primary" className="h-auto min-h-9 w-full whitespace-normal py-1.5 font-semibold" disabled={!ready} onClick={(e) => isUserPress(e) && void startRecording(kind, options)}>
        <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full bg-red-600" />
        <span className="min-w-0">{kind === "voice" ? t.startAt.replace("{time}", clock) : kind === "screen" ? t.chooseAndRecord : t.record}</span>
      </Button>
    ),
  );
}

function Notice({ title, text, children }: { title?: string; text: string; children?: ReactNode }) {
  return (
    <div role="status" className={cn(WELL, "shrink-0 p-2.5")}>
      {title && <p className="text-[12px] font-medium text-text-100">{title}</p>}
      <p className={cn(NOTE, title && "mt-0.5")}>{text}</p>
      {children && <div className="mt-2 flex flex-wrap gap-1.5">{children}</div>}
    </div>
  );
}

function Problem({ problem }: { problem: RecordProblem }) {
  const t = useTranslations().videoRecord;
  if (problem.why === "failed") return <p role="alert" className="break-words text-[11.5px] leading-[16px] text-danger">{t.failed.replace("{error}", problem.error)}</p>;
  const text = {
    busy: t.busy,
    "disk-full": t.diskFull,
    "no-mic": t.micMissing,
    "mic-refused": t.micRefused,
    "mic-blocked": t.micBlocked,
    "no-camera": t.cameraMissing,
    "camera-refused": t.cameraRefused,
    "camera-blocked": t.cameraBlocked,
  }[problem.why];
  const settings = problem.why === "mic-blocked" ? openMicSettings : problem.why === "camera-blocked" ? openCameraSettings : null;
  return (
    <p role="alert" className="text-[11.5px] leading-[16px] text-warning">
      {text}
      {settings && (
        <button type="button" onClick={settings} className="ml-1 text-accent hover:underline">
          {t.openSettings}
        </button>
      )}
    </p>
  );
}
