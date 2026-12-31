import * as Dialog from '@radix-ui/react-dialog';
import { Menu } from 'lucide-react';
import { useContext, useMemo, useRef, type ReactNode } from 'react';
import { ButtonBase } from '../internal/ButtonBase.js';
import { cx } from '../internal/cx.js';
import { OVERLAY } from '../internal/overlay.js';
import { ShellContext, type ShellState } from '../internal/shell.js';

export interface AppShellProps {
  // A <Sidebar>. On desktop it is the side column; when compact it renders only inside the drawer.
  sidebar: ReactNode;
  // Below md. The app decides (channel-web: useIsCompact()); the package reads no media query.
  compact?: boolean;
  // The drawer. Radix keeps its own state when undefined.
  navOpen?: boolean | undefined;
  onNavOpenChange?: ((open: boolean) => void) | undefined;
  // The drawer's accessible name: "Navigation", "Settings navigation".
  navLabel: string;
  // The page, inside <main>.
  children: ReactNode;
}

export interface NavTriggerProps {
  // The icon-only button's name: "Open navigation".
  label: string;
}

type Mode = 'desktop' | 'compact';

// The viewport-high frame. The sidebar and the page sit flat and touching. Desktop puts the rail's tint behind them;
// compact shows the page edge to edge, so its root is the page colour.
const FRAME = {
  desktop: 'ax-box-border ax-flex ax-h-dvh ax-bg-canvas ax-font-sans ax-text-fg',
  compact: 'ax-box-border ax-flex ax-h-dvh ax-bg-surface ax-font-sans ax-text-fg',
} as const;

// The page. Pages own their scrolling, so main only clips (min-w-none lets the flex child shrink below its content).
const MAIN = 'ax-flex ax-min-w-none ax-flex-1 ax-flex-col ax-overflow-hidden ax-bg-surface';

// The drawer: the left edge, full height, the sidebar's width (never wider than the viewport). High contrast drops the
// shadow and the fills, which is all that marks its edge, so it gets a line there only, as a side panel does.
const DRAWER = cx(
  'ax-fixed ax-inset-y-none ax-left-none ax-z-50 ax-box-border ax-w-sidebar ax-max-w-full ax-bg-surface ax-shadow-overlay focus:ax-outline-none',
  'ax-border-0 ax-border-solid forced-colors:ax-border-r',
);

// Shown, as far as the box tree knows: neither it nor an ancestor is display:none (a `hidden` page). checkVisibility where
// the browser has it; otherwise (jsdom) the same walk by hand.
function isShown(el: HTMLElement): boolean {
  if (typeof el.checkVisibility === 'function') return el.checkVisibility();
  for (let node: Element | null = el; node !== null; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

/**
 * The app frame: the sidebar column and the one `<main>` around the page.
 *
 * - Desktop: `sidebar` beside `main`, both edge to edge.
 * - `compact` (below md): `main` is full-bleed and the sidebar leaves the page for a modal drawer at the left edge,
 *   named by `navLabel`, that a `NavTrigger` in the page opens. A Sidebar in the drawer has no aside and no collapse
 *   toggle; its header row holds Close instead.
 *
 * `main` keeps one tree position in both modes, so the page never remounts when `compact` flips (a streaming reply or a
 * composer draft survives a resize). The Dialog root is always rendered for the same reason.
 */
export function AppShell({ sidebar, compact = false, navOpen, onNavOpenChange, navLabel, children }: AppShellProps) {
  const mode: Mode = compact ? 'compact' : 'desktop';
  // Memoised on navLabel so a parent's re-render doesn't re-render every context reader.
  const frameState = useMemo<Record<Mode, ShellState>>(
    () => ({
      desktop: { compact: false, inDrawer: false, navLabel },
      compact: { compact: true, inDrawer: false, navLabel },
    }),
    [navLabel],
  );
  const drawerState = useMemo<ShellState>(() => ({ compact: true, inDrawer: true, navLabel }), [navLabel]);
  const drawerRef = useRef<HTMLDivElement>(null);
  // On open, focus the drawer itself (announced by its name) rather than its first control. With a header that holds
  // no control (the workspace's brand mark) the first control is Close, an IconButton: focusing it would pop its
  // tooltip on every open, and the first Escape would dismiss only the tooltip. Tab still reaches Close and the nav
  // from here. Through a ref, so it doesn't depend on which element Radix dispatches the event on.
  const focusDrawer = (e: Event) => {
    e.preventDefault();
    drawerRef.current?.focus();
  };
  // On close, Radix focuses its one trigger ref, which the last NavTrigger to attach owns. A page can keep another page
  // mounted but hidden (channel-web's agent settings over its conversation, so a draft survives), each with a trigger,
  // and the hidden one may own the ref: focus would land on a button nobody can see (a browser drops it to <body>).
  // So focus the first trigger in this frame that is shown. With none shown, Radix's own return stands.
  const frameRef = useRef<HTMLDivElement>(null);
  const focusTrigger = (e: Event) => {
    const triggers = frameRef.current?.querySelectorAll<HTMLElement>('[data-nav-trigger]') ?? [];
    const shown = [...triggers].find(isShown);
    if (shown === undefined) return;
    e.preventDefault();
    shown.focus();
  };
  // Radix's props are plain optionals, and exactOptionalPropertyTypes rejects an explicit undefined.
  const dialogState = {
    ...(navOpen === undefined ? {} : { open: navOpen }),
    ...(onNavOpenChange === undefined ? {} : { onOpenChange: onNavOpenChange }),
  };
  return (
    <Dialog.Root {...dialogState}>
      <ShellContext.Provider value={frameState[mode]}>
        <div ref={frameRef} className={FRAME[mode]}>
          {!compact && sidebar}
          {compact && (
            <Dialog.Portal>
              <Dialog.Overlay className={OVERLAY} />
              {/* No description, on purpose: Radix warns unless told so. */}
              <Dialog.Content
                ref={drawerRef}
                className={DRAWER}
                aria-describedby={undefined}
                onOpenAutoFocus={focusDrawer}
                onCloseAutoFocus={focusTrigger}
              >
                <Dialog.Title className="ax-sr-only">{navLabel}</Dialog.Title>
                <ShellContext.Provider value={drawerState}>{sidebar}</ShellContext.Provider>
              </Dialog.Content>
            </Dialog.Portal>
          )}
          <main className={MAIN}>{children}</main>
        </div>
      </ShellContext.Provider>
    </Dialog.Root>
  );
}

/**
 * The hamburger that opens AppShell's drawer. Renders nothing unless the shell is compact, so a page can always place
 * it (beside its heading) and it appears only below md. Outside an AppShell it renders nothing.
 *
 * As the Dialog.Trigger it carries aria-haspopup/aria-expanded. When the drawer closes, focus returns to the first
 * NavTrigger in the frame that is shown (AppShell's onCloseAutoFocus), so a hidden page's trigger never takes it.
 */
export function NavTrigger({ label }: NavTriggerProps) {
  const shell = useContext(ShellContext);
  if (!shell?.compact) return null;
  return (
    // Renders only while `compact` (the null above), so no `md:` display variant hides it here. S2c's composites cascade
    // guard (channel-web/src/__tests__/composites-css.test.ts) is why: a composite re-emitting a display class would
    // override any such variant in ui.css.
    <span className="ax-inline-flex">
      <Dialog.Trigger asChild>
        {/* data-nav-trigger is public: channel-web's focus restores find the trigger by it after a remount
            (lib/focus-when-ready.ts NAV_TRIGGER_ATTR). Keep the two strings in step. */}
        <ButtonBase intent="quiet" size="md" iconOnly icon={Menu} aria-label={label} data-nav-trigger="" />
      </Dialog.Trigger>
    </span>
  );
}
