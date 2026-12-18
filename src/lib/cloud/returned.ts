import { newSessionDraft, returnToDraft } from "@/components/ui/chat-input/storage";
import type { SendPayload } from "@/components/ui/claude-style-chat-input";
import { invoke } from "@/lib/ipc";
import type { UnmadeMessage } from "./cloudSessions";

// What was on its way to a session in the cloud and comes back to a chat box: nobody sends it again
// but the user.

interface ReturnedFile {
  id: string;
  name: string;
  type: string;
  blob: Blob;
}

export function returnedPayload(text: string, files: ReturnedFile[]): SendPayload {
  return {
    message: text,
    files: files.map(({ id, name, type, blob }) => {
      const file = new File([blob], name, { type });
      return { id, file, type, preview: type.startsWith("image/") ? URL.createObjectURL(file) : null, uploadStatus: "complete" };
    }),
    pastedContent: [],
    model: "",
    isThinkingEnabled: false,
  };
}

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** Nyxs closed while the changes went up, so the session was never made: its messages are in the box
 *  for new sessions of its folder, and the branch that was for it goes away. */
export function returnUnmade(messages: UnmadeMessage[]): void {
  // The last first: each one is put before what is there.
  for (const { from, message } of [...messages].reverse()) {
    const files = (message.files ?? []).map(({ data, ...f }) => ({ ...f, blob: new Blob([bytesOf(data)], { type: f.type }) }));
    returnToDraft(newSessionDraft(from.workspace), returnedPayload(message.text, files));
  }
  const branches = new Map(messages.flatMap(({ from }) => (from.branch ? [[from.branch, from.workspace] as const] : [])));
  for (const [branch, workspace] of branches) void invoke("cloud_repo_uncarry", { workspace, branch }).catch(() => undefined);
}
