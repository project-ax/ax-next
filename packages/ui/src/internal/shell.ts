import { createContext } from 'react';

// What AppShell tells the components inside it. Internal: not exported from the package.
// - compact: below md the sidebar lives in the drawer, and NavTrigger renders.
// - inDrawer: this subtree is the drawer's content, so a Sidebar drops its aside, its panel look and its collapse toggle.
// - navLabel: the drawer's name ("Navigation", "Settings navigation"); a page header names its NavTrigger from it.
export interface ShellState {
  compact: boolean;
  inDrawer: boolean;
  navLabel: string;
}

// null outside an AppShell.
export const ShellContext = createContext<ShellState | null>(null);

// The NavTrigger's name for a drawer named `navLabel`: "Navigation" -> "Open navigation",
// "Settings navigation" -> "Open settings navigation".
export function navTriggerLabel(navLabel: string): string {
  return `Open ${navLabel.charAt(0).toLowerCase()}${navLabel.slice(1)}`;
}
