// A sound with one channel is as loud in an export as in the editor. Making two channels of it, ffmpeg
// takes 3 dB off each (and Remotion asks it to, with `-ac 2`), while the player plays it whole in both.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

/** One channel, or two. More than two are mixed down to them just as `-ac 2` does. */
export const ONE_OR_TWO = "aformat=sample_fmts=s16,aformat=channel_layouts=stereo|mono";
/** The same sound in both channels, whole; a stereo one comes out as it went in. */
const BOTH = "pan=stereo|c0=FL+FC|c1=FR+FC";

/** Two channels out of any number, with no loss of level. */
export const TO_STEREO = `${ONE_OR_TWO},${BOTH}`;

/** Remotion's filter for a sound, going first through two whole channels. */
export const wholeChannels = (script) => script.replace("[0:a]", `[0:a]${TO_STEREO},`);

let on = false;

/** From now on the sounds Remotion mixes in this process keep their level. Its ffmpeg runs have no place
 *  for another filter, only the file it writes them to. */
export function keepMonoLevel() {
  if (on) return;
  on = true;
  const { spawn } = childProcess;
  childProcess.spawn = (file, args, options) => {
    const script = Array.isArray(args) ? args[args.indexOf("-filter_script:a") + 1] : undefined;
    if (script && args.includes("-filter_script:a") && args[args.indexOf("-ac") + 1] === "2") {
      fs.writeFileSync(script, wholeChannels(fs.readFileSync(script, "utf8")));
    }
    return spawn(file, args, options);
  };
  syncBuiltinESMExports();
}
