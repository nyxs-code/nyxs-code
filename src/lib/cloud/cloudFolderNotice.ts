import type { ChatMessage } from "@/components/Message";

// Every turn of this PC starts in runAssistantTurn, which starts none in a folder of the cloud
// computer and says so with this line.

/** The line of a local conversation whose folder is there. Empty text: the model never reads it. */
export function cloudFolderNotice(): ChatMessage {
  return { id: crypto.randomUUID(), role: "assistant", content: "", createdAt: Date.now(), notice: { kind: "cloudFolder", items: [] } };
}

/** The messages with that line after them, once. */
export function withCloudFolderNotice(messages: ChatMessage[]): ChatMessage[] {
  return messages.at(-1)?.notice?.kind === "cloudFolder" ? messages : [...messages, cloudFolderNotice()];
}
