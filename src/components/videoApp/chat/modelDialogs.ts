// The model menus of Nyxs Video (the chat's and the start's) connect providers and manage models
// in this window: Nyxs' window, where Settings lives, may be hidden or not open at all. Shown by
// VideoModelDialogs, mounted once in the window.

export type ModelDialog = "providers" | "models" | null;

let open: ModelDialog = null;
const listeners = new Set<() => void>();

export function setModelDialog(next: ModelDialog): void {
  open = next;
  for (const fn of [...listeners]) fn();
}

export const modelDialogOpen = (): ModelDialog => open;

export function onModelDialog(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** The model menu's "+": Settings › Providers, to connect one. */
export const openVideoProviders = () => setModelDialog("providers");
/** The model menu's "Manage models": each connected provider's models, to switch them on. */
export const openVideoManageModels = () => setModelDialog("models");
