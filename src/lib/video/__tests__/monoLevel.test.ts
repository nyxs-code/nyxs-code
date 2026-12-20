import childProcess from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepMonoLevel, TO_STEREO } from "../../../../src-tauri/resources/video-template/nyxs/lib/monoLevel.mjs";
import { readArgs } from "../../../../src-tauri/resources/video-template/nyxs/lib/pcm.mjs";

const real = childProcess.spawn;
const dir = mkdtempSync(join(tmpdir(), "nyxs-mono-"));
afterEach(() => {
  childProcess.spawn = real;
  syncBuiltinESMExports();
  rmSync(dir, { recursive: true, force: true });
});

describe("a sound with one channel", () => {
  it("is as loud in an export as in the editor: it goes whole to both before Remotion mixes it", () => {
    const spawn = vi.fn();
    childProcess.spawn = spawn as unknown as typeof real;
    keepMonoLevel();
    keepMonoLevel();
    const script = join(dir, "filter.txt");
    writeFileSync(script, "[0:a]aformat=sample_fmts=s16:sample_rates=48000,volume=0.5:eval=once[a0];[a0]adelay=9S|9S[a1]");
    const args = ["-i", "voice.wav", "-ac", "2", "-filter_script:a", script, "-c:a", "pcm_s16le", "out.wav"];
    childProcess.spawn("ffmpeg", args);
    expect(readFileSync(script, "utf8")).toBe(`[0:a]${TO_STEREO},aformat=sample_fmts=s16:sample_rates=48000,volume=0.5:eval=once[a0];[a0]adelay=9S|9S[a1]`);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0].slice(0, 2)).toEqual(["ffmpeg", args]);
    // Any other process starts as it was asked to.
    childProcess.spawn("node", ["-v"]);
    expect(spawn.mock.calls[1].slice(0, 2)).toEqual(["node", ["-v"]]);
  });

  it("is measured and cleaned at that same level", () => {
    const args: string[] = readArgs("voice.wav", "audio", 0, 48000);
    expect(args[args.indexOf("-af") + 1].endsWith(TO_STEREO)).toBe(true);
    expect(args).not.toContain("-ac");
  });
});
