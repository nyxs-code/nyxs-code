import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useTranslations } from "@/lib/i18n";
import { sizeText } from "./templates/words";
import { timeText, titleOf } from "./versions/words";
import { registerVideoConfirmHost, type VideoConfirmRequest } from "@/lib/video/confirm";

interface Pending {
  request: VideoConfirmRequest;
  done: (accepted: boolean) => void;
}

/** The dialog the Video view uses for a deletion the agent asked for: the agent's call waits
 *  here, and nothing is deleted unless the user accepts. It is the picker's own dialog. */
export function VideoConfirmHost() {
  const { videoPanel: t, videoSettings: ts } = useTranslations();
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);
  useEffect(() => registerVideoConfirmHost((request, done) => setPending({ request, done })), []);
  // Leaving the view is a "no": the agent's call must not wait forever.
  useEffect(() => () => pendingRef.current?.done(false), []);
  if (!pending) return null;
  const { request } = pending;
  const words: { title: string; message: string; confirm?: string } =
    request.kind === "free-space"
      ? { title: ts.freeConfirmTitle.replace("{n}", String(request.files)).replace("{size}", sizeText(request.bytes)), message: ts.freeConfirmMessage, confirm: ts.freeConfirm }
      : request.kind === "delete-template"
      ? { title: t.tplDeleteTitle.replace("{name}", request.template.name), message: t.tplDeleteMessage.replace("{size}", sizeText(request.template.bytes)) }
      : request.kind === "delete-version"
        ? { title: t.verDeleteTitle, message: t.verDeleteMessage.replace("{name}", `${titleOf(request.version, t)}, ${timeText(request.version.at)}`) }
        : { title: t.deleteTitle.replace("{name}", request.project.name), message: (request.project.kind === "remotion" ? t.deleteMessageRemotion : t.deleteMessage).replace("{folder}", request.project.path) };
  const finish = (accepted: boolean) => {
    const p = pending;
    setPending(null);
    p?.done(accepted);
  };
  return (
    <ConfirmDialog
      title={words.title}
      message={words.message}
      confirmLabel={words.confirm ?? t.deleteProject}
      cancelLabel={t.cancel}
      danger
      focusCancel
      onConfirm={() => finish(true)}
      onCancel={() => finish(false)}
    />
  );
}