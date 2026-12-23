import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PlanView } from "@/components/views/PlanView";
import { useTranslations } from "@/lib/i18n";

/** The agent's plan for the video, to read and approve here. `onApply` is unset once it was applied
 *  or the conversation went on. */
export function PlanDialog({ plan, onApply, onClose }: { plan: string; onApply?: () => void; onClose: () => void }) {
  const t = useTranslations();
  return (
    <Dialog open onClose={onClose} className="h-[min(640px,100%)] max-w-[680px] overflow-hidden">
      <DialogHeader className="h-11 border-b border-bg-300 px-4 pb-0 pt-0">
        <DialogTitle>{t.message.viewPlan}</DialogTitle>
      </DialogHeader>
      <div className="min-h-0 flex-1">
        <PlanView plan={plan} />
      </div>
      {onApply && (
        <div className="flex shrink-0 justify-end border-t border-bg-300 px-4 py-3">
          <Button variant="primary" onClick={onApply}>{t.app.applyPlan}</Button>
        </div>
      )}
    </Dialog>
  );
}
