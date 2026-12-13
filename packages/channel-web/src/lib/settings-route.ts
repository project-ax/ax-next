/**
 * Settings' URL contract (S6b-3a) — what a `/workspace/settings/…` path means, and the one spelling each view has.
 *
 * Settings used to be a state-only swap in `App.tsx` with no address: a reload dropped you back on the workspace,
 * nothing in it could be linked, and browser Back left the app instead of leaving Settings. Now `App.tsx` shows
 * Settings exactly when the address is a Settings path, and this file is the translation.
 *
 * Kept pure, beside `workspace-route.ts` and in its style: the grammar is the part worth pinning. Parsing is lenient
 * (a bare `/workspace/settings` or an unknown tab is Skills; an editor path that can't be read is its tab) and strict
 * only about ids, which go through the workspace grammar's own `parseIdSegment`.
 *
 * | Route               | Path                                                                  |
 * |---------------------|-----------------------------------------------------------------------|
 * | settings            | `/workspace/settings/<tab>`, Routines + category `…/routines/<category>` (`scheduled` left off) |
 * | routine-new         | `/workspace/settings/routines/agents/<agentId>/new`                   |
 * | routine-edit        | `/workspace/settings/routines/agents/<agentId>/<routineId>/edit`      |
 * | default-routine-new | `/workspace/settings/routines/defaults/new`                           |
 * | default-routine-edit| `/workspace/settings/routines/defaults/<id>/edit`                     |
 */
import type { AdminTabId } from '@/components/admin/AdminSidebar';
import { ADMIN_ONLY_TABS, ADMIN_PAGES } from '@/components/admin/admin-page';
import { parseIdSegment, parseWorkspaceRoute, workspaceRoutePath } from './workspace-route';

export type RoutineCategory = 'scheduled' | 'self-improvement' | 'defaults';

export type SettingsRoute =
  | { kind: 'settings'; tab: AdminTabId; category?: RoutineCategory }
  | { kind: 'routine-new'; agentId: string }
  | { kind: 'routine-edit'; agentId: string; routineId: string }
  | { kind: 'default-routine-new' }
  | { kind: 'default-routine-edit'; id: string };

export const SETTINGS_ROOT_PATH = '/workspace/settings';

/** The tab a Settings path means when it names none, or one this shell doesn't know. */
const DEFAULT_TAB: AdminTabId = 'skills';

const DEFAULT: SettingsRoute = { kind: 'settings', tab: DEFAULT_TAB };
const ROUTINES: SettingsRoute = { kind: 'settings', tab: 'routines' };
const DEFAULTS: SettingsRoute = { kind: 'settings', tab: 'routines', category: 'defaults' };

function isTab(segment: string): segment is AdminTabId {
  return Object.hasOwn(ADMIN_PAGES, segment);
}

/** Read the part after `/workspace/settings/routines`. */
function parseRoutines(rest: readonly (string | undefined)[]): SettingsRoute {
  const [first, second, third, fourth] = rest;
  if (first === 'agents') {
    const agentId = second === undefined ? null : parseIdSegment(second);
    if (agentId === null) return ROUTINES;
    // `…/<id>/edit` first: a routine whose id is literally `new` is `…/new/edit`, not New routine.
    if (third === 'new' && fourth !== 'edit') return { kind: 'routine-new', agentId };
    const routineId = third === undefined || fourth !== 'edit' ? null : parseIdSegment(third);
    return routineId === null ? ROUTINES : { kind: 'routine-edit', agentId, routineId };
  }
  if (first === 'defaults') {
    if (second === 'new' && third !== 'edit') return { kind: 'default-routine-new' };
    const id = second === undefined || third !== 'edit' ? null : parseIdSegment(second);
    return id === null ? DEFAULTS : { kind: 'default-routine-edit', id };
  }
  if (first === 'self-improvement') return { kind: 'settings', tab: 'routines', category: 'self-improvement' };
  // `scheduled`, nothing, or a category we don't know: the default, spelled without one.
  return ROUTINES;
}

/** Read a browser pathname as a Settings route, or `null` if it isn't a Settings path. Never throws. */
export function parseSettingsRoute(pathname: string): SettingsRoute | null {
  const segments = pathname.split('/').filter((s) => s.length > 0);
  if (segments[0] !== 'workspace' || segments[1] !== 'settings') return null;
  const tab = segments[2];
  if (tab === undefined || !isTab(tab)) return DEFAULT;
  if (tab === 'routines') return parseRoutines(segments.slice(3));
  return { kind: 'settings', tab };
}

/** The canonical path for a route: one URL per view. */
export function settingsRoutePath(route: SettingsRoute): string {
  const routines = `${SETTINGS_ROOT_PATH}/routines`;
  switch (route.kind) {
    case 'settings': {
      const base = `${SETTINGS_ROOT_PATH}/${route.tab}`;
      return route.tab === 'routines' && route.category !== undefined && route.category !== 'scheduled'
        ? `${base}/${route.category}`
        : base;
    }
    case 'routine-new':
      return `${routines}/agents/${encodeURIComponent(route.agentId)}/new`;
    case 'routine-edit':
      return `${routines}/agents/${encodeURIComponent(route.agentId)}/${encodeURIComponent(route.routineId)}/edit`;
    case 'default-routine-new':
      return `${routines}/defaults/new`;
    case 'default-routine-edit':
      return `${routines}/defaults/${encodeURIComponent(route.id)}/edit`;
  }
}

/**
 * The route this person may see for `route`. A tab this shell doesn't know, or an admin-only tab for anyone else, is
 * the default tab; a Workspace defaults page for a non-admin is the nearest page they can open, Routines. The server
 * enforces every admin route on its own; this only keeps the nav honest.
 */
export function allowedSettingsRoute(route: SettingsRoute, isAdmin: boolean): SettingsRoute {
  if (route.kind === 'settings' && (!isTab(route.tab) || (!isAdmin && ADMIN_ONLY_TABS.has(route.tab)))) return DEFAULT;
  if (isAdmin) return route;
  const defaults =
    route.kind === 'default-routine-new' ||
    route.kind === 'default-routine-edit' ||
    (route.kind === 'settings' && route.category === 'defaults');
  return defaults ? ROUTINES : route;
}

/**
 * The canonical path of an in-app address, or `null`: the `isKnown` for `readReturnTo`. A Settings path answers with
 * its canonical spelling; a workspace path counts only if it already is its canonical spelling. Anything else — another
 * origin, a protocol-relative `//host`, an API path — is null. The answer is always re-serialized from a parse, never
 * the string given.
 */
export function knownAppPath(path: string): string | null {
  if (!path.startsWith('/') || path.startsWith('//')) return null;
  const settings = parseSettingsRoute(path);
  if (settings !== null) return settingsRoutePath(settings);
  const workspace = workspaceRoutePath(parseWorkspaceRoute(path));
  return workspace === path ? workspace : null;
}
