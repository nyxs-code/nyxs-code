import { Images, Mic, MonitorPlay, Presentation, ShoppingBag, Smartphone, type LucideIcon } from "lucide-react";
import type { FormatId } from "@/components/video/formats";
import { useTranslations, type Translations } from "@/lib/i18n";
import type { IdeaId } from "./types";

type Texts = Translations["videoApp"];

export interface Idea {
  id: IdeaId;
  name: keyof Texts;
  about: keyof Texts;
  /** The request it writes in the composer, for the user to finish. */
  prompt: keyof Texts;
  /** The format and length it sets the composer's chips to. */
  format: FormatId;
  duration: number;
  Icon: LucideIcon;
  /** Its tile's own color: the fill and the icon's ink. */
  tile: string;
  ink: string;
}

const IDEAS: Idea[] = [
  { id: "social", name: "ideaSocial", about: "ideaSocialAbout", prompt: "ideaSocialPrompt", format: "vertical", duration: 30, Icon: Smartphone, tile: "#581f3c", ink: "#f1b2d2" },
  { id: "tutorial", name: "ideaTutorial", about: "ideaTutorialAbout", prompt: "ideaTutorialPrompt", format: "landscape", duration: 180, Icon: MonitorPlay, tile: "#1f4826", ink: "#a7dcae" },
  { id: "podcast", name: "ideaPodcast", about: "ideaPodcastAbout", prompt: "ideaPodcastPrompt", format: "landscape", duration: 600, Icon: Mic, tile: "#1f3a63", ink: "#a9c8f5" },
  { id: "product", name: "ideaProduct", about: "ideaProductAbout", prompt: "ideaProductPrompt", format: "vertical", duration: 30, Icon: ShoppingBag, tile: "#5a2a17", ink: "#f4bfa6" },
  { id: "memories", name: "ideaMemories", about: "ideaMemoriesAbout", prompt: "ideaMemoriesPrompt", format: "landscape", duration: 60, Icon: Images, tile: "#5c1f23", ink: "#f3b0b3" },
  { id: "class", name: "ideaClass", about: "ideaClassAbout", prompt: "ideaClassPrompt", format: "landscape", duration: 180, Icon: Presentation, tile: "#382b69", ink: "#cdbffa" },
];

/** "Start with an idea": six wide cards, three to a row. */
export function IdeaGrid({ onIdea }: { onIdea: (idea: Idea) => void }) {
  const t = useTranslations().videoApp;
  return (
    <section aria-labelledby="video-home-ideas">
      <h2 id="video-home-ideas" className="mb-3 mt-[46px] text-[12px] font-medium text-text-300">{t.ideasTitle}</h2>
      {/* Three to a row in the 760px column, fewer in a narrow window. */}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2">
        {IDEAS.map((idea) => {
          const { id, name, about, Icon, tile, ink } = idea;
          return (
            <li key={id} className="min-w-0">
              <button
                type="button"
                onClick={() => onIdea(idea)}
                className="flex w-full items-center gap-3 rounded-[8px] border border-bg-300 bg-bg-100 p-2 text-left transition-colors hover:border-text-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="flex h-10 w-14 shrink-0 items-center justify-center rounded-[6px]" style={{ background: tile, color: ink }}>
                  <Icon className="h-[22px] w-[22px]" strokeWidth={1.75} aria-hidden />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[13px] font-medium leading-[18px] text-text-100">{t[name]}</span>
                  <span className="truncate text-[12px] leading-[17px] text-text-400">{t[about]}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
