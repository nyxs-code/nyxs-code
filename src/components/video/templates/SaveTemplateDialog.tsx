import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, LayoutTemplate, Loader2, Type } from "lucide-react";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { saveAsTemplate } from "@/lib/video/templateCreate";
import { templateContent, templateDraft, type TemplateSlot } from "@/lib/video/templates";
import { validateTimeline, type Asset, type Timeline } from "@/lib/video/timelineSchema";
import { flushSave, getTimelineState } from "@/lib/video/timelineStore";
import { listTemplates, readTimeline, templateNeeds, type TemplateInfo, type TemplateNeeds, type VideoProjectInfo } from "@/lib/video/videoApi";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ClipIcon } from "../ClipIcon";
import { Toggle } from "../inspector/fields";
import { formatDuration } from "../timecode";
import { useAssetThumbnail } from "../useAssetThumbnail";
import { listText, sizeText } from "./words";

interface Loaded {
  timeline: Timeline;
  needs: TemplateNeeds;
  templates: TemplateInfo[];
}

/** Keeps a video as a template: which of its files and texts change each time, and what goes with it. */
export function SaveTemplateDialog({ workspace, project, onClose }: { workspace: string; project: VideoProjectInfo; onClose: () => void }) {
  const t = useTranslations().videoPanel;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [name, setName] = useState(project.name);
  /** What the user turned on or off; the rest is as `templateDraft` proposes. */
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      // The open video's last edit may still be on its way to the file.
      if (getTimelineState().project?.slug === project.slug) await flushSave();
      const r = validateTimeline(JSON.parse(await readTimeline(workspace, project.slug)));
      if (!r.ok) throw new Error(r.errors[0]);
      const { scenes } = templateContent(r.timeline, [], []);
      const [needs, templates] = await Promise.all([templateNeeds(workspace, project.slug, scenes), listTemplates()]);
      return { timeline: r.timeline, needs, templates };
    })().then(
      (l) => alive && setLoaded(l),
      (e: unknown) => alive && setError(describeError(e, getTranslations(getLanguage()))),
    );
    return () => {
      alive = false;
    };
  }, [workspace, project.slug]);

  const draft = useMemo(() => (loaded ? templateDraft(loaded.timeline) : null), [loaded]);
  const changes = (item: { changes: boolean }, key: string) => marks[key] ?? item.changes;
  const files = draft?.files.map((f) => ({ ...f, on: changes(f, `file:${f.id}`) })) ?? [];
  const texts = draft?.texts.map((x) => ({ ...x, on: changes(x, `text:${x.key}`) })) ?? [];
  const pictures = files.filter((f) => f.kind !== "audio");
  const sounds = files.filter((f) => f.kind === "audio");
  const slots = files.filter((f) => f.on).map((f) => f.id);
  const kept = loaded ? templateContent(loaded.timeline, slots, []).fixed : [];
  const sceneOnly = loaded ? loaded.needs.sceneMedia.filter((src) => !kept.some((f) => f.src === src)) : [];
  const bytes = loaded ? [...kept.map((f) => f.src), ...sceneOnly].reduce((sum, src) => sum + (loaded.needs.sizes[src] ?? 0), loaded.needs.sceneBytes) : 0;
  const names = [...kept.map((f) => f.name), ...sceneOnly.map((src) => src.replace(/^.*\//, ""))];
  const same = loaded?.templates.find((x) => !x.broken && x.name.toLowerCase() === name.trim().toLowerCase());
  const empty = !!draft && files.length === 0 && texts.length === 0;

  const save = async () => {
    if (!name.trim() || saving || !draft) return;
    setSaving(true);
    setError(null);
    await saveAsTemplate(workspace, project.slug, { name: name.trim(), slots, texts: texts.filter((x) => x.on).map((x) => x.key), replaces: same?.id }).then(
      () => setSaved(true),
      (e: unknown) => setError(t.tplSaveFailed.replace("{error}", describeError(e, getTranslations(getLanguage())))),
    );
    setSaving(false);
  };
  const toggle = (key: string, on: boolean) => setMarks((m) => ({ ...m, [key]: on }));
  const count = (list: { on: boolean }[]) => t.tplCount.replace("{n}", String(list.filter((x) => x.on).length)).replace("{total}", String(list.length));

  return (
    <Dialog open onClose={onClose} dismissible={!saving} className="flex max-h-[min(720px,calc(100vh-72px))] max-w-[560px] flex-col">
      <DialogHeader>
        <LayoutTemplate className="h-4 w-4 text-accent" />
        <DialogTitle>{t.tplSaveTitle}</DialogTitle>
      </DialogHeader>
      {saved ? (
        <>
          <div className="flex items-center gap-2.5 px-4 py-4">
            <Check className="h-4 w-4 shrink-0 text-success" />
            <p role="status" className="text-[13px] leading-snug text-text-100">{t.tplSaved.replace("{name}", name.trim())}</p>
          </div>
          <DialogFooter>
            <Button variant="primary" onClick={onClose}>{t.close}</Button>
          </DialogFooter>
        </>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 custom-scrollbar">
            <label className="block">
              <span className="mb-1.5 block text-[12px] font-medium text-text-200">{t.name}</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void save();
                }}
                className="h-8 w-full rounded-[6px] border border-bg-300 bg-bg-0 px-2.5 text-[13px] text-text-100 outline-none focus:border-accent/70"
              />
            </label>
            {same && <p className="mt-1.5 text-[11.5px] leading-snug text-text-300">{t.tplReplaces}</p>}
            {!draft && !error && <Loader2 className="mx-auto my-10 h-5 w-5 animate-spin text-text-400" />}
            {empty && <p className="py-8 text-center text-[12.5px] text-text-300">{t.tplNothing}</p>}
            {draft && !empty && <p className="mt-3 text-[12px] leading-snug text-text-300">{t.tplMark}</p>}
            {pictures.length > 0 && (
              <Group title={t.tplPictures} count={count(pictures)}>
                {pictures.map((f) => (
                  <Item key={f.id} name={f.name} detail={fileDetail(f, t)} on={f.on} onChange={(on) => toggle(`file:${f.id}`, on)}>
                    <Picture workspace={workspace} slug={project.slug} asset={loaded?.timeline.assets.find((a) => a.id === f.id)} />
                  </Item>
                ))}
              </Group>
            )}
            {texts.length > 0 && (
              <Group title={t.tplTexts} count={count(texts)}>
                {texts.map((x) => (
                  <Item key={x.key} name={x.text.replace(/\s+/g, " ")} detail={t.tplFromTo.replace("{a}", formatDuration(x.from, 1)).replace("{b}", formatDuration(x.to, 1))} on={x.on} onChange={(on) => toggle(`text:${x.key}`, on)}>
                    <Type className="h-3.5 w-3.5 text-text-400" />
                  </Item>
                ))}
              </Group>
            )}
            {sounds.length > 0 && (
              <Group title={t.tplSounds} count={count(sounds)}>
                {sounds.map((f) => (
                  <Item key={f.id} name={f.name} detail={fileDetail(f, t)} on={f.on} onChange={(on) => toggle(`file:${f.id}`, on)}>
                    <ClipIcon type="audio" className="h-3.5 w-3.5 text-text-400" />
                  </Item>
                ))}
              </Group>
            )}
          </div>
          {error && <p role="alert" className="mx-4 mt-2 break-words rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{error}</p>}
          <DialogFooter className="mt-2 border-t border-bg-300/50">
            <p className="mr-auto min-w-0 text-[11.5px] leading-snug text-text-400">
              {draft && !empty && (names.length ? (names.length === 1 ? t.tplTakesOne : t.tplTakes).replace("{n}", String(names.length)).replace("{size}", sizeText(bytes)).replace("{names}", listText(names, 3)) : t.tplTakesNone)}
            </p>
            <Button variant="ghost" onClick={onClose} disabled={saving}>{t.cancel}</Button>
            <Button variant="primary" onClick={() => void save()} disabled={!draft || empty || saving || !name.trim()}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {same ? t.tplReplace : t.tplSave}
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  );
}

const fileDetail = (f: TemplateSlot, t: { tplPieces: string }) => (f.clips > 1 ? `${formatDuration(f.seconds, 1)} · ${t.tplPieces.replace("{n}", String(f.clips))}` : formatDuration(f.seconds, 1));

function Group({ title, count, children }: { title: string; count: string; children: ReactNode }) {
  return (
    <section className="mt-1.5">
      <div className="flex h-8 items-center text-[12px] font-semibold text-text-100">
        {title}
        <span className="ml-auto text-[11.5px] font-normal tabular-nums text-text-400">{count}</span>
      </div>
      {children}
    </section>
  );
}

function Item({ name, detail, on, onChange, children }: { name: string; detail: string; on: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return (
    <div className="-mx-2 flex h-[42px] items-center gap-2.5 rounded-[6px] px-2 hover:bg-bg-200/50">
      <span className="relative flex h-[30px] w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] bg-bg-0">{children}</span>
      <span className="min-w-0 flex-1 leading-[1.35]">
        <span className="block truncate text-[12.5px] text-text-100">{name}</span>
        <span className="block truncate text-[11px] tabular-nums text-text-400">{detail}</span>
      </span>
      <Toggle on={on} onChange={onChange} label={name} />
    </div>
  );
}

function Picture({ workspace, slug, asset }: { workspace: string; slug: string; asset: Asset | undefined }) {
  const thumb = useAssetThumbnail(workspace, slug, asset);
  return thumb ? <img src={thumb} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" /> : <ClipIcon type={asset?.kind === "image" ? "image" : "video"} className="h-3.5 w-3.5 text-text-400" />;
}
