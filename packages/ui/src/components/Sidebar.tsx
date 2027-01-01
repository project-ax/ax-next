import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, PanelLeft, X } from 'lucide-react';
import { useContext, type ReactNode } from 'react';
import { BackLink, type PageBack } from '../internal/BackLink.js';
import { cx } from '../internal/cx.js';
import { ShellContext } from '../internal/shell.js';
import { SidebarContext, type SidebarState } from '../internal/sidebar.js';
import { IconButton } from './IconButton.js';

export type SidebarProps = {
  /** Names the nav landmark: "Workspace", "Settings". The aside around it is always "Sidebar". */
  label: string;
  /** Below the nav, outside it: the account menu. Still rendered while collapsed, so pass its compact form then. */
  footer?: ReactNode;
  /** The icon rail: 56px wide, header hidden, nav content centred. Ignored in AppShell's drawer. */
  collapsed?: boolean;
  /** Renders the Hide/Show sidebar toggle in the header row; called with the next state. Not rendered in the drawer. */
  onCollapsedChange?: ((collapsed: boolean) => void) | undefined;
  /** The nav content. */
  children: ReactNode;
} & (
  | {
      /** Above the nav, outside it: a brand mark. Not rendered while collapsed. */
      header?: ReactNode;
      back?: never;
    }
  | {
      /**
       * Where this menu leads back to ("Workspace", from Settings). It takes the header's place, so pass one or the
       * other; its arrow lines up with the words of the items below.
       */
      back: PageBack;
      header?: never;
    }
);

// The rail: a flat tint beside the page. Full height of its parent; the column never shrinks.
const PANEL =
  'ax-box-border ax-flex ax-h-full ax-shrink-0 ax-flex-col ax-overflow-hidden ax-bg-canvas ax-text-fg ax-font-sans';

// In AppShell's drawer: the dialog is the panel, so no aside and no fill of its own; the sidebar fills the drawer.
const IN_DRAWER = 'ax-box-border ax-flex ax-h-full ax-w-full ax-flex-col ax-overflow-hidden ax-text-fg ax-font-sans';

const WIDTH = {
  expanded: 'ax-w-sidebar',
  collapsed: 'ax-w-sidebar-collapsed',
} as const;

// What the header holds starts where the items' icons do, 16px in.
const HEADER_ROW = {
  expanded: 'ax-flex ax-shrink-0 ax-items-center ax-gap-sm ax-py-md ax-pl-lg ax-pr-md',
  collapsed: 'ax-flex ax-shrink-0 ax-items-center ax-justify-center ax-py-md',
} as const;

// The sidebar owns the slots' padding, so a caller passes bare content. The footer holds a control padded like the nav's
// items, so its side padding is the nav's. In the rail the footer's content is centred.
const FOOTER = {
  expanded: 'ax-shrink-0 ax-px-sm ax-py-md',
  collapsed: 'ax-flex ax-shrink-0 ax-justify-center ax-py-md',
} as const;

// The nav takes the remaining height and scrolls on its own (min-h-none lets a flex child shrink below its content).
// Its gap spaces the NavSections (and anything between them), so a caller needs no wrapper: a wrapper would also cut a
// `fill` section off from the free height.
const NAV = {
  expanded: 'ax-flex ax-min-h-none ax-flex-1 ax-flex-col ax-gap-lg ax-overflow-y-auto ax-px-sm',
  collapsed: 'ax-flex ax-min-h-none ax-flex-1 ax-flex-col ax-items-center ax-gap-lg ax-overflow-y-auto ax-px-xs',
} as const;

// What the nav content reads: NavSection and NavItem draw the rail while collapsed. The drawer is always expanded.
const STATE: Record<'expanded' | 'collapsed', SidebarState> = {
  expanded: { collapsed: false },
  collapsed: { collapsed: true },
};

/**
 * The side column: `aside "Sidebar"`, a header row (`header` and the collapse toggle), one `nav` named by `label`
 * around `children`, then `footer`. Header and footer sit outside the nav. Sidebar adds no heading.
 *
 * `children` are NavSections holding NavItems: the Sidebar tells them whether it is the rail, so the same items draw
 * rows when expanded or in the drawer and icon-only squares when collapsed.
 *
 * - `collapsed` is the icon rail: the header is not rendered, only the toggle (centred), and the nav content is centred.
 * - The toggle renders only with `onCollapsedChange`. It says "Hide sidebar" when expanded and "Show sidebar" when
 *   collapsed, and a click reports the next state.
 * - Inside AppShell's drawer (below md) the dialog holds it: no aside (an aside may not sit inside a dialog), no panel
 *   look, always expanded, and the header row's control is Close instead of the toggle.
 */
export function Sidebar({ label, header: slot, back, footer, collapsed = false, onCollapsedChange, children }: SidebarProps) {
  const header = back ? <BackLink back={back} icon={ArrowLeft} size="md" /> : slot;
  const inDrawer = useContext(ShellContext)?.inDrawer ?? false;
  if (inDrawer) {
    return (
      <div className={IN_DRAWER}>
        <SidebarBody
          label={label}
          mode="expanded"
          header={header}
          control={
            <Dialog.Close asChild>
              <IconButton icon={X} size="sm" intent="quiet" label="Close" />
            </Dialog.Close>
          }
          footer={footer}
        >
          {children}
        </SidebarBody>
      </div>
    );
  }
  const mode = collapsed ? 'collapsed' : 'expanded';
  // The header row's one control. In the drawer, Close takes its place (above).
  const control = onCollapsedChange ? (
    <IconButton
      icon={PanelLeft}
      size="sm"
      intent="quiet"
      label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
      onClick={() => onCollapsedChange(!collapsed)}
    />
  ) : null;
  return (
    <aside aria-label="Sidebar" className={cx(PANEL, WIDTH[mode])}>
      <SidebarBody label={label} mode={mode} header={collapsed ? null : header} control={control} footer={footer}>
        {children}
      </SidebarBody>
    </aside>
  );
}

interface SidebarBodyProps {
  label: string;
  mode: 'expanded' | 'collapsed';
  header: ReactNode;
  control: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}

// A slot renders when it holds something React would draw (not undefined, null, a boolean or ''), so an empty slot
// leaves no padded row behind.
const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== '' && typeof node !== 'boolean';

// Everything inside the outer element (the aside, or the drawer's fill). Not exported.
function SidebarBody({ label, mode, header, control, footer, children }: SidebarBodyProps) {
  return (
    <SidebarContext.Provider value={STATE[mode]}>
      {(present(header) || present(control)) && (
        <div className={HEADER_ROW[mode]}>
          {/* The header takes the free width, so the control sits at the row's end even with no header. */}
          {mode === 'expanded' && <div className="ax-min-w-none ax-flex-1">{header}</div>}
          {control}
        </div>
      )}
      <nav aria-label={label} className={NAV[mode]}>
        {children}
      </nav>
      {present(footer) && <div className={FOOTER[mode]}>{footer}</div>}
    </SidebarContext.Provider>
  );
}
