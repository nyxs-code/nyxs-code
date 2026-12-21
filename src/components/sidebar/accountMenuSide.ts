/** Where the menu opens: over the sidebar's account row (up, submenus to the right), or under a
 *  title bar's account button at the window's right (down, submenus to the left). */
export type AccountMenuSide = "sidebar" | "titlebar";

export const MENU_AT: Record<AccountMenuSide, string> = {
  sidebar: "bottom-full left-2 mb-2",
  titlebar: "top-full right-0 mt-0.5",
};

/** Where a submenu opens beside its row. */
export const SUBMENU_AT: Record<AccountMenuSide, string> = {
  sidebar: "left-full bottom-0 ml-1",
  titlebar: "right-full top-0 mr-1",
};
