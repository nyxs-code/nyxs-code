import { useState } from "react";
import type { VideoHomeHost } from "@/components/video/VideoView";
import { useTranslations } from "@/lib/i18n";
import { ProjectButtons, ProjectGrid } from "./home/ProjectGrid";
import { PageColumn } from "./pages/PageColumn";
import { PageSearch } from "./pages/PageSearch";

/** "Your videos": every video of the folder, with a search by name. */
export function VideosPage({ host, blank, onEditExisting, onPickFolder }: {
  host: VideoHomeHost;
  blank: { about: string; onClick: () => void };
  onEditExisting: () => void;
  onPickFolder: () => void;
}) {
  const t = useTranslations().videoApp;
  const [query, setQuery] = useState("");
  return (
    <PageColumn
      title={t.yourVideos}
      right={
        <>
          {!!host.projects?.length && <PageSearch value={query} onChange={setQuery} placeholder={t.searchVideos} />}
          <ProjectButtons host={host} onEditExisting={onEditExisting} />
        </>
      }
    >
      <ProjectGrid host={host} blank={blank} query={query} onPickFolder={onPickFolder} />
    </PageColumn>
  );
}
