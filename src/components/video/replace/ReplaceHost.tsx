import { ReplaceNotice } from "./ReplaceNotice";
import { ReplacePanel } from "./ReplacePanel";
import { useReplaceUi } from "./replaceActions";

/** Where the editor draws the choice of a clip's new file, and what replacing it left to decide. */
export function ReplaceHost({ workspace, slug, visible }: { workspace: string; slug: string; visible: boolean }) {
  const { choosing, notice } = useReplaceUi();
  if (!visible) return null;
  return (
    <>
      {notice && !choosing && <ReplaceNotice notice={notice} />}
      {choosing && <ReplacePanel {...choosing} workspace={workspace} slug={slug} />}
    </>
  );
}
