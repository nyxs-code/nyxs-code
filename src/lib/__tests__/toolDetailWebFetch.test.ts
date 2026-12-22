import { describe, expect, it } from "vitest";
import { describeToolCall } from "@/lib/toolDetail";

const label = (command: string) => describeToolCall("Bash", { command });

describe("a command that reads the web", () => {
  it("shows as a web search when that is all it does", () => {
    for (const command of [
      "curl -s https://x.dev/a",
      'curl -sL "https://x.dev/a" 2>&1 | head -20',
      "curl -s \\\n  https://x.dev/a",
      "(Invoke-WebRequest https://x.dev/a).Content",
    ]) expect(label(command), command).toEqual({ name: "WebSearch", detail: "https://x.dev/a" });
    expect(label('curl "https://x.dev/a?b=1&c=2"').detail).toBe("https://x.dev/a?b=1&c=2");
  });

  it("shows as the command when it does other work or asks this computer", () => {
    for (const command of [
      "cat > prev.mjs <<'E'\nnew URL(q.url,'http://x')\nE\ncurl -s http://127.0.0.1:4101/health\nnode pages.mjs",
      "npm run build && curl https://x.dev/a",
      "curl https://x.dev/a; node run.mjs",
      "curl -s http://localhost:4101/api",
      "curl -s http://127.0.0.1:4101/api$r",
      "curl --version",
      "grep -rn curl https://x.dev",
    ]) expect(label(command), command).toEqual({ name: "Bash", detail: command });
  });
});
