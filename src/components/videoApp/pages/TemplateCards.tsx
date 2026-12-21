import { useCallback, useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { AlertTriangle, Ellipsis, LayoutTemplate } from "lucide-react";
import { FilterChip } from "@/components/video/library/PanelChrome";
import { makeAndTell } from "@/components/video/templates/madeStore";
import { TemplateFillDialog } from "@/components/video/templates/TemplateFillDialog";
import { useTemplateMenu } from "@/components/video/templates/useTemplateMenu";
import { getLanguage, getTranslations, useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { listTemplates, type TemplateInfo } from "@/lib/video/videoApi";
import { IDEAS } from "../home/ideas";
import type { PageHost } from "../pageHost";
import { CardButton, CardGrid, CardItem } from "./cards";

type Shown = "all" | "yours" | "ideas";

/** The user's templates, the newest first, and the six ideas. With `most`, only that many cards. */
export function TemplateCards({ host, most }: { host: PageHost; most?: number }) {
  const t = useTranslations().videoApp;
  const tp = useTranslations().videoPanel;
  const [shown, setShown] = useState<Shown>("all");
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filling, setFilling] = useState<TemplateInfo | null>(null);
  const load = useCallback(
    () =>
      listTemplates().then(
        (list) => {
          setTemplates(list);
          setError(null);
        },
        (e: unknown) => setError(describeError(e, getTranslations(getLanguage()))),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const menu = useTemplateMenu(templates, load);

  const ideas = shown === "yours" ? [] : IDEAS;
  // The hint is a card too: how to get more is always in sight.
  const room = most === undefined ? Infinity : Math.max(1, most - ideas.length - 1);
  const yours = shown === "ideas" ? [] : [...templates].sort((a, b) => b.createdAt - a.createdAt).slice(0, room);
  const failed = error ?? menu.error;

  return (
    <>
      <div className="mb-2.5 flex min-h-7 flex-wrap items-center gap-1">
        {(["all", "yours", "ideas"] as const).map((id) => (
          <FilterChip key={id} on={shown === id} label={{ all: t.tplAll, yours: t.tplYours, ideas: t.tplIdeas }[id]} onClick={() => setShown(id)} />
        ))}
      </div>
      {failed && <p role="alert" className="mb-2.5 break-words rounded-[6px] bg-red-500/10 px-2.5 py-2 text-[12px] text-red-600 dark:text-red-400">{failed}</p>}
      <CardGrid>
        {yours.map((x) => {
          const files = (x.slots.length === 1 ? tp.tplFilesOne : tp.tplFiles).replace("{n}", String(x.slots.length));
          const texts = (x.texts.length === 1 ? tp.tplTextsOne : tp.tplTextsMany).replace("{n}", String(x.texts.length));
          const open = menu.menuFor === x.id;
          return (
            <CardItem
              key={x.id}
              onContextMenu={(e) => {
                e.preventDefault();
                menu.openAt(x.id, e.clientX, e.clientY);
              }}
            >
              <CardButton
                name={x.name}
                line={x.broken ? tp.tplBroken : `${files} · ${texts}`}
                disabled={x.broken}
                onClick={() => setFilling(x)}
                picture={<Cover template={x} />}
              />
              {menu.renaming === x.id && <div className="absolute inset-x-2 bottom-1.5 rounded-[6px] bg-bg-100">{menu.renameField(x)}</div>}
              <button
                type="button"
                aria-label={tp.tplOptions.replace("{name}", x.name)}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  menu.openAt(x.id, r.right - 200, r.bottom + 4);
                }}
                className={cn("absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-[6px] bg-black/60 text-white hover:bg-black/80 focus-visible:opacity-100", open ? "opacity-100" : "opacity-0 group-hover:opacity-100")}
              >
                <Ellipsis className="h-4 w-4" />
              </button>
            </CardItem>
          );
        })}
        {ideas.map(({ id, name, about, Icon, tile, ink }) => (
          <CardItem key={id}>
            <CardButton
              name={t[name]}
              line={t[about]}
              onClick={() => host.startIdea(id)}
              picture={
                <span className="absolute inset-0 flex items-center justify-center" style={{ background: tile, color: ink }}>
                  <Icon aria-hidden className="h-[30px] w-[30px]" strokeWidth={1.75} />
                </span>
              }
            />
          </CardItem>
        ))}
        {shown !== "ideas" && (
          <li className="flex min-h-[152px] flex-col items-center justify-center gap-2 rounded-[8px] border border-dashed border-text-500 bg-bg-0/60 px-4 text-center">
            <LayoutTemplate aria-hidden className="h-5 w-5 text-text-400" />
            <span className="text-[11.5px] leading-4 text-text-400">{tp.tplNoneHint}</span>
          </li>
        )}
      </CardGrid>
      {menu.overlays}
      {filling && (
        <TemplateFillDialog
          template={filling}
          workspace={host.workspace}
          onClose={() => setFilling(null)}
          onCreate={(fill) => {
            setFilling(null);
            host.newProject({ name: fill.name, make: (workspace) => makeAndTell(workspace, filling, fill) });
          }}
        />
      )}
    </>
  );
}

function Cover({ template: x }: { template: TemplateInfo }) {
  return (
    <span className="absolute inset-0 flex items-center justify-center bg-bg-200/60 p-[7px]">
      {x.broken ? (
        <AlertTriangle aria-hidden className="h-5 w-5 text-warning" />
      ) : x.cover ? (
        <img src={`${convertFileSrc(x.cover)}?v=${x.createdAt}`} alt="" draggable={false} loading="lazy" className="max-h-full max-w-full rounded object-contain" />
      ) : (
        <LayoutTemplate aria-hidden className="h-5 w-5 text-text-400" />
      )}
    </span>
  );
}
