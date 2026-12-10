import { useContext, type ReactNode } from 'react';
import { PageContext, usePageGuard } from './page.js';
import { ShellContext } from './shell.js';

// The document scrolls, as on these screens today; one gutter, so no media queries.
const FRAME = 'ax-box-border ax-flex ax-min-h-dvh ax-flex-col ax-bg-surface ax-px-lg';

// Internal: not exported from the package. A full-screen page is the whole screen: no AppShell around it (AppShell has
// its own <main>), no page around it. Both throw outside production, like usePageGuard; in production they render anyway.
export function FullScreenFrame({ name, children }: { name: 'FocusPage' | 'BasePage'; children: ReactNode }) {
  usePageGuard(name);
  const shell = useContext(ShellContext);
  if (shell !== null && process.env.NODE_ENV !== 'production') {
    throw new Error(`${name}: renders outside AppShell — a full-screen page is the whole screen, with its own main landmark.`);
  }
  return (
    <main className={FRAME}>
      <PageContext.Provider value={true}>{children}</PageContext.Provider>
    </main>
  );
}
