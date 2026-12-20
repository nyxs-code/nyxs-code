import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, Clapperboard, Loader2 } from "lucide-react";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import type { TemplateFill as Filled } from "@/lib/video/templateCreate";
import { listTemplates, type TemplateInfo, type VideoPreset } from "@/lib/video/videoApi";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AspectGlyph } from "./AspectGlyph";
import { FORMATS, formatLabels, type FormatId } from "./formats";
import { NumberInput, Segmented } from "./inspector/fields";
import { TemplateFill } from "./templates/TemplateFill";
import { TemplateList } from "./templates/TemplateList";
import { useTemplateFill } from "./templates/useTemplateFill";

const FPS = [24, 25, 30, 60];

interface Props {
  workspace: string | null;
  onClose: () => void;
  onCreate: (name: string, preset: VideoPreset) => void;
  onCreateFromTemplate: (template: TemplateInfo, fill: Filled) => void;
}

/** A new video: blank, or from one of the user's templates. */
export function NewVideoDialog({ open, ...props }: Props & { open: boolean }) {
  return open ? <NewVideo {...props} /> : null;
}

function NewVideo({ workspace, onClose, onCreate, onCreateFromTemplate }: Props) {
  const t = useTranslations().videoPanel;
  const [from, setFrom] = useState<"blank" | "template">("blank");
  const [templates, setTemplates] = useState<TemplateInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [filling, setFilling] = useState<TemplateInfo | null>(null);

  const load = () =>
    listTemplates().then(
      (list) => {
        setTemplates(list);
        // The newest one is ready to go; a choice that was deleted isn't kept.
        setChosen((id) => (list.some((x) => x.id === id) ? id : list.find((x) => !x.broken)?.id ?? null));
      },
      (e: unknown) => {
        setTemplates([]);
        setError(describeError(e, getTranslations(getLanguage())));
      },
    );
  useEffect(() => {
    void load();
  }, []);

  if (filling && workspace) {
    return (
      <FillBody
        key={filling.id}
        template={filling}
        workspace={workspace}
        onBack={() => setFilling(null)}
        onClose={onClose}
        onCreate={(fill) => {
          onCreateFromTemplate(filling, fill);
          onClose();
        }}
      />
    );
  }
  const start = <Segmented value={from} options={[{ value: "blank", label: t.tplBlank }, { value: "template", label: t.tplFrom }]} onChange={setFrom} />;
  if (from === "blank") return <BlankBody start={start} onClose={onClose} onCreate={onCreate} />;
  const usable = (id: string | null) => templates?.find((x) => x.id === id && !x.broken) ?? null;
  return (
    <Dialog open onClose={onClose} className="max-w-lg">
      <Header />
      <div className="space-y-3.5 px-4 pb-1">
        {start}
        {error && <p role="alert" className="break-words rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{error}</p>}
        {templates ? <TemplateList templates={templates} chosen={chosen} onChoose={setChosen} onOpen={(id) => setFilling(usable(id))} onChanged={load} /> : <Loader2 className="mx-auto my-12 h-5 w-5 animate-spin text-text-400" />}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>{t.cancel}</Button>
        <Button variant="primary" onClick={() => setFilling(usable(chosen))} disabled={!usable(chosen)}>{t.tplNext}</Button>
      </DialogFooter>
    </Dialog>
  );
}

function Header() {
  const t = useTranslations().videoPanel;
  return (
    <DialogHeader>
      <Clapperboard className="h-4 w-4 text-accent" />
      <DialogTitle>{t.newVideoTitle}</DialogTitle>
    </DialogHeader>
  );
}

function FillBody({ template, workspace, onBack, onClose, onCreate }: { template: TemplateInfo; workspace: string; onBack: () => void; onClose: () => void; onCreate: (fill: Filled) => void }) {
  const t = useTranslations().videoPanel;
  const fill = useTemplateFill(template);
  const [name, setName] = useState("");
  const create = () => {
    if (fill.ready && !fill.looking) onCreate(fill.fill(name.trim() || template.name));
  };
  return (
    <Dialog open onClose={onClose} className="flex max-h-[min(760px,calc(100vh-72px))] max-w-[576px] flex-col">
      <DialogHeader>
        <Button variant="ghost" icon onClick={onBack} aria-label={t.tplBack} className="-ml-1.5">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <DialogTitle className="truncate">{template.name}</DialogTitle>
      </DialogHeader>
      <TemplateFill template={template} fill={fill} workspace={workspace} name={name} onName={setName} onSubmit={create} />
      <DialogFooter>
        <p className="mr-auto min-w-0 text-[11.5px] leading-snug text-text-400">{fill.unfilled > 0 && !fill.looking && (fill.unfilled === 1 ? t.tplLeftOne : t.tplLeft).replace("{n}", String(fill.unfilled))}</p>
        <Button variant="ghost" onClick={onClose}>{t.cancel}</Button>
        <Button variant="primary" onClick={create} disabled={!fill.ready || fill.looking}>
          {fill.looking && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t.tplCreate}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

function BlankBody({ start, onClose, onCreate }: { start: ReactNode; onClose: () => void; onCreate: (name: string, preset: VideoPreset) => void }) {
  const t = useTranslations().videoPanel;
  const [name, setName] = useState("");
  const [presetId, setFormatId] = useState<FormatId>("landscape");
  const [fps, setFps] = useState(30);
  const [seconds, setSeconds] = useState(10);
  const preset = FORMATS.find((p) => p.id === presetId)!;
  const labels = formatLabels(t);

  // Creating runs npm install, which takes a while: the view shows its progress, not the dialog.
  const create = () => {
    onCreate(name.trim() || t.namePlaceholder, { width: preset.width, height: preset.height, fps, durationInFrames: Math.max(1, Math.round(seconds * fps)) });
    onClose();
  };

  return (
    <Dialog open onClose={onClose} className="max-w-lg">
      <Header />
      <div className="space-y-4 px-4 pb-1">
        {start}
        <label className="block">
          <span className="mb-1.5 block text-[12px] font-medium text-text-200">{t.name}</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") create();
            }}
            placeholder={t.namePlaceholder}
            className="h-8 w-full rounded-[6px] border border-bg-300 bg-bg-0 px-2.5 text-[13px] text-text-100 outline-none placeholder:text-text-400 focus:border-accent/70"
          />
        </label>
        <div>
          <span className="mb-1.5 block text-[12px] font-medium text-text-200">{t.format}</span>
          <div role="radiogroup" aria-label={t.format} className="grid grid-cols-5 gap-1.5">
            {FORMATS.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={presetId === p.id}
                onClick={() => setFormatId(p.id)}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-[6px] border px-1 py-2 transition-colors",
                  presetId === p.id ? "border-accent bg-accent/10 text-accent" : "border-bg-300 text-text-300 hover:border-text-400 hover:bg-bg-200/50",
                )}
              >
                <AspectGlyph width={p.width} height={p.height} />
                <span className="text-[11.5px] font-medium text-text-100">{labels[p.id]}</span>
                <span className="text-[10.5px] tabular-nums text-text-400">{p.width}×{p.height}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <span className="mb-1.5 block text-[12px] font-medium text-text-200">{t.frameRate}</span>
            <div role="radiogroup" aria-label={t.frameRate} className="flex h-7 rounded-[6px] border border-bg-300 bg-bg-0 p-0.5">
              {FPS.map((f) => (
                <button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={fps === f}
                  onClick={() => setFps(f)}
                  className={cn("flex-1 rounded-[4px] text-[12px] tabular-nums transition-colors", fps === f ? "bg-bg-200 text-text-100" : "text-text-300 hover:text-text-100")}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="mb-1.5 block text-[12px] font-medium text-text-200">{t.duration}</span>
            <NumberInput aria-label={t.duration} value={seconds} min={1} max={3600} suffix={t.seconds} onChange={(v) => setSeconds(v)} className="[&_input]:h-7 [&_input]:pr-16" />
          </div>
        </div>
        <p className="text-[11.5px] tabular-nums text-text-400">{t.sizeFps.replace("{w}", String(preset.width)).replace("{h}", String(preset.height)).replace("{fps}", String(fps))} · {Math.round(seconds * fps)} {t.frames}</p>
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>{t.cancel}</Button>
        <Button variant="primary" onClick={create}>
          {t.create}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
