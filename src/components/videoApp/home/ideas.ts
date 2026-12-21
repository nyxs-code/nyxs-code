import { Images, Mic, MonitorPlay, Presentation, ShoppingBag, Smartphone, type LucideIcon } from "lucide-react";
import type { FormatId } from "@/components/video/formats";
import type { Translations } from "@/lib/i18n";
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

/** The six ideas the templates offer beside the user's own. */
export const IDEAS: Idea[] = [
  { id: "social", name: "ideaSocial", about: "ideaSocialAbout", prompt: "ideaSocialPrompt", format: "vertical", duration: 30, Icon: Smartphone, tile: "#581f3c", ink: "#f1b2d2" },
  { id: "tutorial", name: "ideaTutorial", about: "ideaTutorialAbout", prompt: "ideaTutorialPrompt", format: "landscape", duration: 180, Icon: MonitorPlay, tile: "#1f4826", ink: "#a7dcae" },
  { id: "podcast", name: "ideaPodcast", about: "ideaPodcastAbout", prompt: "ideaPodcastPrompt", format: "landscape", duration: 600, Icon: Mic, tile: "#1f3a63", ink: "#a9c8f5" },
  { id: "product", name: "ideaProduct", about: "ideaProductAbout", prompt: "ideaProductPrompt", format: "vertical", duration: 30, Icon: ShoppingBag, tile: "#5a2a17", ink: "#f4bfa6" },
  { id: "memories", name: "ideaMemories", about: "ideaMemoriesAbout", prompt: "ideaMemoriesPrompt", format: "landscape", duration: 60, Icon: Images, tile: "#5c1f23", ink: "#f3b0b3" },
  { id: "class", name: "ideaClass", about: "ideaClassAbout", prompt: "ideaClassPrompt", format: "landscape", duration: 180, Icon: Presentation, tile: "#382b69", ink: "#cdbffa" },
];
