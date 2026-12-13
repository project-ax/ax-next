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
import { knownAppPath, parseSettingsRoute } from '@/lib/settings-route';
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
  agent: 'Chat',
  'agent-settings': 'Agent settings',
};

/** What a path is called in "Back to …": a Settings tab's nav label, else its workspace page's kind. */
export function backLabelFor(path: string): string {
  const settings = parseSettingsRoute(path);
  if (settings !== null) {
    const tab = settings.kind === 'settings' ? settings.tab : 'routines';
    return SETTINGS_TAB_LABELS[tab];
  }
  return WORKSPACE_LABELS[parseWorkspaceRoute(path).kind];
}

interface ExitContext {
  fallback: string;
  /** False once the page has unmounted. */
  alive: { current: boolean };
}

const FallbackContext = createContext<ExitContext | null>(null);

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
  // One frame later, if focus is on nothing, it goes to the destination's h1. Focus someone took on purpose stays.
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active !== null && active !== document.body && active.isConnected) return;
        const h1 = document.querySelector('h1');
        if (h1 === null) return;
        if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
        h1.focus();
      });
    },
    [],
  );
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
