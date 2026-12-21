import { useState } from "react";
import { ChevronLeft, LayoutTemplate, Loader2 } from "lucide-react";
import { useTranslations } from "@/lib/i18n";
import type { TemplateFill as Filled } from "@/lib/video/templateCreate";
import type { TemplateInfo } from "@/lib/video/videoApi";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TemplateFill } from "./TemplateFill";
import { useTemplateFill } from "./useTemplateFill";

/** The files and texts of a template, before the video is made. `onBack` goes to the list it was chosen
 *  from; without a folder yet (`workspace`), files are chosen but not dropped. */
export function TemplateFillDialog({ template, workspace, onBack, onClose, onCreate }: { template: TemplateInfo; workspace: string | null; onBack?: () => void; onClose: () => void; onCreate: (fill: Filled) => void }) {
  const t = useTranslations().videoPanel;
  const fill = useTemplateFill(template);
  const [name, setName] = useState("");
  const create = () => {
    if (fill.ready && !fill.looking) onCreate(fill.fill(name.trim() || template.name));
  };
  return (
    <Dialog open onClose={onClose} className="flex max-h-[min(760px,calc(100vh-72px))] max-w-[576px] flex-col">
      <DialogHeader>
        {onBack ? (
          <Button variant="ghost" icon onClick={onBack} aria-label={t.tplBack} className="-ml-1.5">
            <ChevronLeft className="h-4 w-4" />
          </Button>
        ) : (
          <LayoutTemplate className="h-4 w-4 text-accent" />
        )}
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
