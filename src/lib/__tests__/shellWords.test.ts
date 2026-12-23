import { describe, expect, it } from "vitest";
import { expandVariables, resolvePath, shellSegments } from "@/lib/shellWords";

const expanded = (command: string) => expandVariables(shellSegments(command)).at(-1)!.join(" ");

describe("expandVariables", () => {
  it("puts the variables the same command set in their place", () => {
    expect(expanded('R=/c/wt; cd "$R"')).toBe("cd /c/wt");
    expect(expanded('export R="/c/my wt" && cd "${R}/sub"')).toBe("cd /c/my wt/sub");
    expect(expanded("A=/c; B=$A/wt; cd $B")).toBe("cd /c/wt");
    expect(expanded('$wt = "D:/wt"; cd $wt')).toBe("cd D:/wt");
    expect(expanded('$wt="D:/wt"; cd $wt')).toBe("cd D:/wt");
  });

  it("leaves what only the shell knows as it is", () => {
    expect(expanded('cd "$HOME/wt"')).toBe("cd $HOME/wt");
    expect(expanded("R=$(git rev-parse --show-toplevel); cd $R")).toBe("cd $R");
    expect(expanded("R=/a; R=$(pwd); cd $R")).toBe("cd $R");
    // Set for that command only.
    expect(expanded("R=/a make; cd $R")).toBe("cd $R");
  });
});

describe("resolvePath", () => {
  it("turns Git Bash's drive paths into Windows' only in a Windows folder", () => {
    expect(resolvePath("D:/app", "/c/Users/me/wt")).toBe("C:/Users/me/wt");
    expect(resolvePath("D:/app", "/c")).toBe("C:/");
    expect(resolvePath("D:/app", "/code/wt")).toBe("/code/wt");
    expect(resolvePath("/home/me/app", "/c/wt")).toBe("/c/wt");
  });

  it("keeps absolute paths and joins relative ones", () => {
    expect(resolvePath("D:/app/", "../wt")).toBe("D:/app/../wt");
    expect(resolvePath("D:/app", "E:\\wt")).toBe("E:\\wt");
  });
});
