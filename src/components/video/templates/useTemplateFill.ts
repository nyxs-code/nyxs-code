import { useEffect, useMemo, useState } from "react";
import { getLanguage, getTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import type { TemplateFill } from "@/lib/video/templateCreate";
import { fillTemplate, type FillState, type TemplateSlot } from "@/lib/video/templates";
import { validateTimeline, type Asset, type Timeline } from "@/lib/video/timelineSchema";
import { lookAtFiles, templateTimeline, type ChosenFile, type TemplateInfo } from "@/lib/video/videoApi";

/** A place's file: being looked at, or what was found. */
export type SlotFile = { looking: true } | { looking: false; file: ChosenFile };
type Files = Readonly<Record<string, SlotFile>>;

export interface SlotProblem {
  /** Why the file can't go there: its place keeps the example. */
  error: ChosenFile["error"];
  state: FillState;
}

const errText = (e: unknown) => describeError(e, getTranslations(getLanguage()));
const without = (files: Files, ids: string[]): Files => Object.fromEntries(Object.entries(files).filter(([id]) => !ids.includes(id)));

/** A sound's place takes a sound, or a video's; a picture's place, a video or a picture. */
const fits = (slot: TemplateSlot, asset: Asset) => (slot.kind === "audio" ? asset.kind !== "image" : asset.kind !== "audio");

/** Where each file goes: the first of the places, in order, that takes it and is still free. Chosen
 *  for one place (`exact`), a file that doesn't suit it is told there instead of going elsewhere. */
export function placeFiles(slots: TemplateSlot[], found: ChosenFile[], exact: boolean): { placed: Record<string, ChosenFile>; extra: number } {
  const placed: Record<string, ChosenFile> = {};
  let extra = 0;
  found.forEach((file, i) => {
    const first = exact && i === 0 ? slots[0] : undefined;
    if (first && file.asset && !fits(first, file.asset)) {
      placed[first.id] = { ...file, asset: null, error: "unsupported" };
      return;
    }
    const slot = slots.find((s) => !placed[s.id] && (!file.asset || fits(s, file.asset)));
    if (slot) placed[slot.id] = file;
    else extra++;
  });
  return { placed, extra };
}

/** The choices made to fill a template: one file for each place, and the words. */
export function useTemplateFill(template: TemplateInfo) {
  const [doc, setDoc] = useState<Timeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<Files>({});
  const [texts, setTexts] = useState<Readonly<Record<string, string>>>({});
  /** How many of the files chosen together had no place left. */
  const [extra, setExtra] = useState(0);

  useEffect(() => {
    let alive = true;
    templateTimeline(template.id)
      .then((text) => {
        const r = validateTimeline(JSON.parse(text));
        if (!r.ok) throw new Error(r.errors[0]);
        if (alive) setDoc(r.timeline);
      })
      .catch((e: unknown) => {
        if (alive) setError(errText(e));
      });
    return () => {
      alive = false;
    };
  }, [template.id]);

  /** Puts files in their places: from `at` on when one was chosen, else in the empty ones. */
  const choose = async (getPaths: () => Promise<string[]>, at?: string) => {
    setError(null);
    setExtra(0);
    const targets = at ? template.slots.slice(template.slots.findIndex((s) => s.id === at)) : template.slots.filter((s) => !files[s.id]);
    let waiting: string[] = [];
    try {
      const paths = await getPaths();
      if (!paths.length) return;
      waiting = targets.slice(0, paths.length).map((s) => s.id);
      const looking: Files = Object.fromEntries(waiting.map((id) => [id, { looking: true }]));
      setFiles((f) => ({ ...f, ...looking }));
      const { placed, extra: left } = placeFiles(targets, await lookAtFiles(paths), !!at);
      setExtra(left);
      const found: Files = Object.fromEntries(Object.entries(placed).map(([id, file]) => [id, { looking: false, file }]));
      setFiles((f) => ({ ...without(f, waiting), ...found }));
    } catch (e) {
      setFiles((f) => without(f, waiting));
      setError(errText(e));
    }
  };

  /** Changes two places' files for each other. */
  const swap = (a: string, b: string) => {
    if (a === b) return;
    setFiles((f) => ({ ...without(f, [a, b]), ...(f[b] ? { [a]: f[b] } : {}), ...(f[a] ? { [b]: f[a] } : {}) }));
  };

  // The same work that will make the video says how each file sits in its place.
  const states = useMemo(() => {
    const fills: Record<string, Asset> = {};
    for (const [slot, f] of Object.entries(files)) if (!f.looking && f.file.asset) fills[slot] = { ...f.file.asset, src: "media/chosen" };
    return doc ? fillTemplate(doc, fills).states : {};
  }, [doc, files]);

  const usable = (slot: string) => {
    const f = files[slot];
    return f && !f.looking && f.file.asset ? f.file : null;
  };
  const fill = (name: string): TemplateFill => ({
    name,
    files: Object.fromEntries(template.slots.flatMap((s) => (usable(s.id) ? [[s.id, usable(s.id)!.path]] : []))),
    // A text left alone, or emptied, keeps the template's.
    texts: Object.fromEntries(Object.entries(texts).filter(([, text]) => text.trim())),
  });

  return {
    ready: !!doc,
    error,
    files,
    texts,
    extra,
    looking: Object.values(files).some((f) => f.looking),
    unfilled: template.slots.filter((s) => !usable(s.id)).length,
    setText: (key: string, text: string) => setTexts((x) => ({ ...x, [key]: text })),
    choose,
    swap,
    clear: (slot: string) => setFiles((f) => without(f, [slot])),
    problem: (slot: string): SlotProblem => {
      const f = files[slot];
      return { error: f && !f.looking ? f.file.error : null, state: states[slot] ?? "ok" };
    },
    fill,
  };
}
