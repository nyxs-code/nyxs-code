// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Message, type ChatMessage } from "@/components/Message";
import { ReplyStoppedNotice } from "@/components/message/ReplyStoppedNotice";
import { getLanguage, getTranslations } from "@/lib/i18n";

afterEach(cleanup);

const tr = getTranslations(getLanguage()).chatUi;

describe("ReplyStoppedNotice", () => {
  it("says the safety filter stopped the reply", () => {
    render(<ReplyStoppedNotice stop={{ reason: "safety", category: "cyber" }} />);
    expect(screen.getByRole("status").textContent).toBe(tr.replyStoppedSafety);
  });

  it("says the reply missed the format asked for", () => {
    render(<ReplyStoppedNotice stop={{ reason: "schema" }} />);
    expect(screen.getByRole("status").textContent).toBe(tr.replyStoppedSchema);
  });

  it("shows under a reply with nothing written, once it ended", () => {
    const reply = { id: "a1", role: "assistant", content: "", replyStop: { reason: "safety" } } as ChatMessage;
    const view = render(<Message message={{ ...reply, streaming: true }} chatId="c1" />);
    expect(view.container.textContent).not.toContain(tr.replyStoppedSafety);
    view.rerender(<Message message={reply} chatId="c1" />);
    expect(view.container.textContent).toContain(tr.replyStoppedSafety);
  });
});
