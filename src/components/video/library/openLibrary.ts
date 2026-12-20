import { runVideoCommandHere } from "@/lib/video/commands";
import { setLibraryTab, type LibraryTab } from "./libraryTab";

/** Shows a tab of the library from elsewhere in the editor, opening the panel if it was folded. */
export function openLibrary(tab: LibraryTab): void {
  setLibraryTab(tab);
  void runVideoCommandHere("view.panel", { panel: "bin", open: true });
}
