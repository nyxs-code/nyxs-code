// A 3D model of the asset library as a clip: a scene of its own with the model on a floor, turning
// slowly. The library's card and the agent's `add_scene {model}` write the same file.

import { invoke } from "@/lib/ipc";
import { assetLibrary, type AssetLine } from "./assetLibraryTool";
import { VideoToolError } from "./agentEdits";

export interface ModelScene {
  /** File name in scenes/. */
  file: string;
  exportName: string;
  code: string;
  /** The model's name, for the clip. */
  name: string;
}

/** "polyhaven.bar_chair_round_01" → "ModelPolyhavenBarChairRound01". */
const exportOf = (id: string) =>
  `Model${id
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("")}`;

export function modelScene(asset: Pick<AssetLine, "id" | "name" | "use">): ModelScene {
  // The library says which of its files the kit loads: asset("<id>", "<file>").
  const file = /asset\("[^"]+", "([^"]+)"\)/.exec(asset.use)?.[1];
  if (!file) throw new VideoToolError(`"${asset.name}" (${asset.id}) can't be used as a model.`);
  const exportName = exportOf(asset.id);
  // Overcast: under the day's sun a white model burns out and loses its detail.
  const code = `import { useCurrentFrame, useVideoConfig } from "remotion";
import { Ground, Model, World, asset } from "@nyxs/3d";

export const ${exportName}: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  // Further away in a vertical video, so the whole model fits as it turns.
  const far = width >= height ? 3.4 : 5.2;
  return (
    <World camera={[{ at: 0, pos: [0, far * 0.32, far], look: [0, 0.5, 0], fov: 34 }]} light="overcast">
      <Ground paint="asphalt" />
      <Model src={asset(${JSON.stringify(asset.id)}, ${JSON.stringify(file)})} fit={1.2} turn={frame - 30} />
    </World>
  );
};
`;
  return { file: `${exportName}.tsx`, exportName, code, name: asset.name };
}

/** A model of the library that can be used, by its id. */
export async function libraryModel(id: string): Promise<AssetLine> {
  const { assets } = (await assetLibrary({ action: "list", kind: "model" })) as { assets?: AssetLine[] };
  const found = assets?.find((a) => a.id === id);
  if (!found) throw new VideoToolError(`There is no model "${id}" in the library: asset_library {action: "search", kind: "model"} lists them.`);
  if (found.status !== "ready") throw new VideoToolError(`"${found.name}" (${id}) is pending review: asset_library {action: "review"} first.`);
  return found;
}

export const scenePath = (projectPath: string, file: string) => `${projectPath.replace(/\\/g, "/")}/scenes/${file}`;

/** Writes the model's scene, unless the project already has it: it may have been changed since. */
export async function writeModelScene(projectPath: string, scene: ModelScene): Promise<void> {
  const path = scenePath(projectPath, scene.file);
  if (await invoke<boolean>("agent_path_exists", { path })) return;
  await invoke<string>("agent_write_file", { path, content: scene.code, scope: null, allowConfig: false, expectedMtime: null });
}
