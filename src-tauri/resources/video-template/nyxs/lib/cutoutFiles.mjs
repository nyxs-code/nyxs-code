// The people the app cut out of a project's footage (src-tauri/src/video/cutout.rs), put where a render's
// page finds them.
import fs from "node:fs";
import path from "node:path";

/** In the bundle's public folder, and in the one of a copy of the project that runs on its own. */
export const CUTOUT_DIR = "nyxs-cutout";

/** Turns `{asset: {path, spans, width, height}}` into what the engine draws, with a `url`. One that isn't
 *  there is left out: the engine says which clip lacks it. */
export function placeCutouts(serveUrl, sources) {
  if (!sources) return undefined;
  const dir = path.join(serveUrl, "public", CUTOUT_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  for (const [asset, { path: file, spans, width, height }] of Object.entries(sources)) {
    const name = path.basename(file);
    const to = path.join(dir, name);
    // The bundle is shared by several renders, and a cutout never changes once it has a name.
    if (!fs.existsSync(to)) {
      try {
        fs.linkSync(file, to);
      } catch {
        try {
          fs.copyFileSync(file, to);
        } catch {
          continue;
        }
      }
    }
    out[asset] = { url: `${CUTOUT_DIR}/${name}`, spans, width, height };
  }
  return out;
}

/** What of them a picture depends on, for whoever keeps pictures. */
export const cutoutMark = (sources) => Object.entries(sources ?? {}).map(([asset, s]) => `${asset}=${path.basename(s.path)}`).sort().join(",");
