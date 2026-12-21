import { useArtifacts } from "@/lib/artifacts/artifactStore";
import { shareMetaOf } from "@/lib/artifacts/shareMeta";
import type { Artifact } from "@/lib/artifacts/types";

/** Someone else's shared artifact this user can only look at: they are a viewer, or its owner
 *  deleted it. The engine refuses their writes too; this takes the edit tools away. */
export const isReadOnlyArtifact = (a: Artifact | undefined): boolean => {
  const meta = a ? shareMetaOf(a) : undefined;
  return !!meta && meta.role !== "owner" && (meta.role === "viewer" || !!meta.deletedAt);
};

export function useArtifactReadOnly(artifactId: string | null | undefined): boolean {
  const { artifacts } = useArtifacts();
  return isReadOnlyArtifact(artifactId ? artifacts.find((a) => a.id === artifactId) : undefined);
}
