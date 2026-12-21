import type { ReplyFooterFn } from "@/components/message/replyFooter";
import { ReplyChanges } from "./ReplyChanges";

/** What Nyxs Video puts under each finished reply: the same function always, or every row would draw again. */
export const replyChanges: ReplyFooterFn = (message) => <ReplyChanges message={message} />;
