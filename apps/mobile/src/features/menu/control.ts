import { createContext, useContext } from "react";
import type { Home } from "./settle";

/**
 * The menu under Conversas (`MenuHost`), as what opens it knows it: the workspace's name over the list and a pull to
 * the right on the home. It keeps one identity while the window keeps its width, so nothing that reads it is drawn
 * again as the menu opens and closes.
 */
export interface MenuControl extends Home {
  open: () => void;
  close: () => void;
  /** A finger came down that may pull it: what it shows is read now, so it is there by the time it is in sight. */
  wake: () => void;
}

/** None where there is no menu to open: a wide window (its panes and its tab bar are in sight), a sheet, a preview. */
export const MenuContext = createContext<MenuControl | null>(null);

export const useMenu = (): MenuControl | null => useContext(MenuContext);
