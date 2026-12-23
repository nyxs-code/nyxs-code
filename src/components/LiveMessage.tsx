import type { ComponentProps } from "react";
import { Message } from "@/components/Message";
import { useLiveMessage } from "@/lib/liveMessages";

/** A row's message, read live while it streams (liveMessages.ts): a tick re-renders this row,
 *  not the app above it. */
export function LiveMessage(props: ComponentProps<typeof Message>) {
  const message = useLiveMessage(props.chatId, props.message);
  return <Message {...props} message={message} />;
}
