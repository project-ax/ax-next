import { createContext } from 'react';

// What a Sidebar tells the nav inside it. Internal: not exported from the package.
// - collapsed: the icon rail, so NavItems draw icon-only squares and NavSections show no labels. Always false in
//   AppShell's drawer, which never collapses.
export interface SidebarState {
  collapsed: boolean;
}

// null outside a Sidebar: a NavSection there is its own nav landmark.
export const SidebarContext = createContext<SidebarState | null>(null);
