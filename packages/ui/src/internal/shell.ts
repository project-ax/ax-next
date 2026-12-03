import { createContext } from 'react';

// What AppShell tells the components inside it. Internal: not exported from the package.
// - compact: below md the sidebar lives in the drawer, and NavTrigger renders.
// - inDrawer: this subtree is the drawer's content, so a Sidebar drops its aside, its panel look and its collapse toggle.
export interface ShellState {
  compact: boolean;
  inDrawer: boolean;
}

// null outside an AppShell.
export const ShellContext = createContext<ShellState | null>(null);
