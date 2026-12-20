// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Message, type ChatMessage } from "@/components/Message";
import { setLanguage } from "@/lib/i18n";

afterEach(async () => {
  cleanup();
  await setLanguage("en-US");
});

describe("a reply the user stopped", () => {
  it("says so in the app's language, in a chat kept from before too", async () => {
    const kept = "Hecho a medias.\n\n_⏹ Interrumpido por el usuario._";
    const message = { id: "a1", role: "assistant", content: kept } as ChatMessage;
    const view = render(<Message message={message} chatId="c1" />);
    expect(view.container.textContent).toContain("⏹ Interrupted by the user.");
    expect(view.container.textContent).not.toContain("Interrumpido");
    await act(() => setLanguage("es-ES"));
    expect(view.container.textContent).toContain("⏹ Interrumpido por el usuario.");
    expect(message.content).toBe(kept);
  });
});
