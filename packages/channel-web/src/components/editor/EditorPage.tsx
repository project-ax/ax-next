/**
 * EditorPage (S6b-3a): the page frame every routed editor sits on. A `DetailPage` whose back link names where the
 * person came from and takes them there, whose title takes focus when the page opens, and whose exits go through the
 * leave guard (back) or past it (`done`, after a save that landed).
 *
 * "Opened from somewhere" is the entry's `returnTo`, read through `knownAppPath`: a known path or nothing. Back then
 * steps back in history, so the person lands on the page they left, scroll and all. A pasted or reloaded link has no
 * `returnTo`; back pushes the fallback.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactNode } from 'react';
import { DetailPage } from '@project-ax/ui';
import { SETTINGS_TAB_LABELS } from '@/components/admin/AdminSidebar';
import { goBack, pushPath, readReturnTo, replacePath } from '@/lib/app-history';
import { leaveThen, releaseAllLeaveGuards } from '@/lib/leave-guard';
import { focusFirstWhenReady, keyboardIsClaimed } from '@/lib/focus-when-ready';
import { knownAppPath, parseSettingsRoute, settingsRouteTab } from '@/lib/settings-route';
import { parseWorkspaceRoute, type WorkspaceRoute } from '@/lib/workspace-route';

export interface EditorPageProps {
  title: string;
  description?: string | undefined;
  /** Where back goes when the page was reached by a link, not opened from somewhere. A canonical app path. */
  fallback: string;
  children: ReactNode;
}

const WORKSPACE_LABELS: Record<WorkspaceRoute['kind'], string> = {
  today: 'Today',
  tasks: 'Tasks',
  task: 'Task',
  'task-new': 'New task',
  'task-edit': 'Edit task',
  'task-checkin': 'Check-in',
  skills: 'Skills',
  skill: 'Skill',
  'skill-offer': 'Skill',
  agent: 'Chat',
  'agent-settings': 'Agent settings',
};

/** What a path is called in "Back to …": a Settings tab's nav label, else its workspace page's kind. */
export function backLabelFor(path: string): string {
  const settings = parseSettingsRoute(path);
  if (settings !== null) {
    if (settings.kind === 'agent-edit') return 'Edit agent';
    if (settings.kind === 'connector-directory') return 'Directory';
    return SETTINGS_TAB_LABELS[settingsRouteTab(settings)];
  }
  return WORKSPACE_LABELS[parseWorkspaceRoute(path).kind];
}

interface ExitContext {
  fallback: string;
  /** False once the page has unmounted. */
  alive: { current: boolean };
}

const FallbackContext = createContext<ExitContext | null>(null);

/** The last editor page's wait to focus the page it left for, if one is still running. */
let pendingExitFocus: (() => void) | null = null;

function cancelExitFocus(): void {
  pendingExitFocus?.();
  pendingExitFocus = null;
}

/**
 * The page returned to's title: the h1 in a page header, which is how every page frame renders its title. Not just any
 * h1 — the workspace paints a full-screen loading page first ("Loading your workspace…"), whose h1 is no header's and
 * is gone a moment later, taking focus with it. A title that isn't focusable yet becomes so (`tabindex="-1"`).
 */
function destinationTitle(root: ParentNode): HTMLElement | null {
  const h1 = root.querySelector<HTMLElement>('header h1');
  if (h1 !== null && !h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
  return h1;
}

function exitsFor(fallback: string, alive: { current: boolean } = { current: true }) {
  return {
    done(to?: string) {
      // A save that lands after the person left (Discard-and-leave mid-save) moves nobody.
      if (!alive.current) return;
      releaseAllLeaveGuards();
      if (to !== undefined) replacePath(to);
      else if (readReturnTo(knownAppPath) !== null) goBack();
      else replacePath(fallback);
    },
    cancel() {
      leaveThen(() => {
        if (readReturnTo(knownAppPath) !== null) goBack();
        else pushPath(fallback);
      });
    },
  };
}

/** For the editor inside: leave after a landed save (no question), back to the opener or to `to`. */
export function useEditorExit(): { done(to?: string): void; cancel(): void } {
  const context = useContext(FallbackContext);
  if (context === null) throw new Error('useEditorExit must be used inside an EditorPage');
  return exitsFor(context.fallback, context.alive);
}

/**
 * The last word on focus inside an editor page. An editor that re-reads itself (Discard after a save we couldn't
 * confirm, a 409's "Reload and discard my changes", Try again on a load error) remounts its body, and the control
 * that had focus goes with it. A dialog's focus scope used to catch that; a page has none, so focus fell to `<body>`
 * (S6-walk). When the control last focused inside the page has left the document and nothing holds focus, the page's
 * title takes it.
 *
 * It acts last and only on a real loss. It waits three ticks, past every two-tick restore in the app (SaveBar's,
 * DialogShell's, `afterDialogCloses`), so a restore the editor makes itself wins. It forgets focus that moved outside
 * the page (a dialog, the shell), so those surfaces' own restores are never second-guessed. A page that has gone
 * focuses nothing. Returns the cleanup.
 */
function keepFocusOnThePage(title: HTMLElement | null): () => void {
  // The page's column: its header (the title's) and its body, SaveBar included.
  const page = title?.closest('header')?.parentElement ?? null;
  if (title === null || page === null) return () => undefined;
  let last: Element | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onFocusIn = (event: FocusEvent) => {
    last = event.target instanceof Element && page.contains(event.target) ? event.target : null;
  };
  const afterTicks = (n: number, fn: () => void) => {
    timer = setTimeout(() => (n > 1 ? afterTicks(n - 1, fn) : fn()), 0);
  };
  const observer = new MutationObserver(() => {
    if (last === null || last.isConnected || keyboardIsClaimed(document)) return;
    last = null;
    afterTicks(3, () => {
      // No scroll: on a phone the header scrolls away, and a jump to the top reads as the page moving under them.
      if (!keyboardIsClaimed(document) && title.isConnected) title.focus({ preventScroll: true });
    });
  });
  document.addEventListener('focusin', onFocusIn);
  observer.observe(page, { childList: true, subtree: true });
  return () => {
    document.removeEventListener('focusin', onFocusIn);
    observer.disconnect();
    clearTimeout(timer);
  };
}

export function EditorPage({ title, description, fallback, children }: EditorPageProps) {
  const target = readReturnTo(knownAppPath) ?? fallback;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const exitContext = useMemo<ExitContext>(() => ({ fallback, alive }), [fallback]);
  useLayoutEffect(() => {
    titleRef.current?.focus();
  }, []);
  // Leaving: the page returned to may not focus its title, and the control that had focus is gone with this page.
  // Focus goes to the destination's h1 as soon as there is one (a workspace page paints a loading state first), with
  // `focusFirstWhenReady`'s rules: focus someone took on purpose stays, and the wait is time-bounded. A new editor
  // page opening calls off the wait (its own title has focus).
  useEffect(() => {
    cancelExitFocus();
    return () => {
      if (keyboardIsClaimed(document) && document.activeElement?.isConnected === true) return;
      pendingExitFocus = focusFirstWhenReady([destinationTitle]);
    };
  }, []);
  useEffect(() => keepFocusOnThePage(titleRef.current), []);
  const onNavigate = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    exitsFor(fallback).cancel();
  };
  return (
    <FallbackContext.Provider value={exitContext}>
      <DetailPage
        title={title}
        description={description}
        back={{ label: backLabelFor(target), href: target, onNavigate }}
        titleRef={titleRef}
      >
        {children}
      </DetailPage>
    </FallbackContext.Provider>
  );
}
