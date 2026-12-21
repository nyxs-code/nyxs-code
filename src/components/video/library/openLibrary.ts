import { runVideoCommandHere } from "@/lib/video/commands";
import { setLibraryTab, setLibraryViews, type LibraryTab, type LibraryViews } from "./libraryTab";

/** Shows a tab of the library from elsewhere in the editor, opening the panel if it was folded; `views` says which
 *  of its cards. */
export function openLibrary(tab: LibraryTab, views?: Partial<LibraryViews>): void {
  if (views) setLibraryViews(views);
  setLibraryTab(tab);
  void runVideoCommandHere("view.panel", { panel: "bin", open: true });
}
