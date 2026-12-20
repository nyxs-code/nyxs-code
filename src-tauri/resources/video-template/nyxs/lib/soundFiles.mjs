// The sounds the app made for a project's clips (src-tauri/src/video/sound.rs), put where a render's page
// finds them.
import fs from "node:fs";
import path from "node:path";

/** In the bundle's public folder, and in the one of a copy of the project that runs on its own. */
export const SOUND_DIR = "nyxs-sound";

/** Instead of its sounds, an asset whose sound can't be read (`SILENT` in sound.rs). */
const SILENT = "silent";

/** Turns `{asset: {key: {path, spans}}}` into what the engine plays, `{asset: {key: {url, spans}}}`. A
 *  file that isn't there stops the render: the clip would go out with another sound. */
export function placeSounds(serveUrl, sources) {
  if (!sources) return undefined;
  const dir = path.join(serveUrl, "public", SOUND_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  for (const [asset, byKey] of Object.entries(sources)) {
    for (const [key, { path: file, spans }] of Object.entries(byKey)) {
      if (key === SILENT) {
        (out[asset] ??= {})[key] = { url: "", spans: [] };
        continue;
      }
      const name = path.basename(file);
      const to = path.join(dir, name);
      // The bundle is shared by several renders, and a mix never changes once it has a name.
      if (!fs.existsSync(to)) {
        try {
          fs.linkSync(file, to);
        } catch {
          try {
            fs.copyFileSync(file, to);
          } catch (e) {
            throw new Error(`The sound made for a clip is missing (${name}): ${e.message}`);
          }
        }
      }
      (out[asset] ??= {})[key] = { url: `${SOUND_DIR}/${name}`, spans };
    }
  }
  return out;
}
