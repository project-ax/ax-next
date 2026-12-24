/**
 * Settings' URL contract (S6b-3a) — what a `/workspace/settings/…` path means, and the one spelling each view has.
 *
 * Settings used to be a state-only swap in `App.tsx` with no address: a reload dropped you back on the workspace,
 * nothing in it could be linked, and browser Back left the app instead of leaving Settings. Now `App.tsx` shows
 * Settings exactly when the address is a Settings path, and this file is the translation.
 *
 * Kept pure, beside `workspace-route.ts` and in its style: the grammar is the part worth pinning. Parsing is lenient
 * (a bare `/workspace/settings` or an unknown tab is the first tab; an editor path that can't be read is its tab) and strict
 * only about ids, which go through the workspace grammar's own `parseIdSegment`.
 *
 * | Route               | Path                                                                  |
 * |---------------------|-----------------------------------------------------------------------|
 * | settings            | `/workspace/settings/<tab>`, Routines + category `…/routines/<category>` (`scheduled` left off) |
 * | routine-new         | `/workspace/settings/routines/agents/<agentId>/new`                   |
 * | routine-edit        | `/workspace/settings/routines/agents/<agentId>/<routineId>/edit`      |
 * | default-routine-new | `/workspace/settings/routines/defaults/new`                           |
 * | default-routine-edit| `/workspace/settings/routines/defaults/<id>/edit`                     |
 * | workspace-skill-new | `/workspace/settings/skills/workspace/new` (admin): a company skill   |
 * | workspace-skill-edit| `/workspace/settings/skills/workspace/<skillId>/edit` (admin)         |
 * | agent-new           | `/workspace/settings/agents/new`                                      |
 * | agent-edit          | `/workspace/settings/agents/<agentId>/edit`                           |
 * | connector-new       | `/workspace/settings/connectors/new` (remote MCP server), `…/connectors/new/general` (admin) |
 * | connector-edit      | `/workspace/settings/connectors/<connectorId>/edit` (admin)          |
 * | connector-request   | `/workspace/settings/connectors/requests/<connectorId>/set-up` (admin) |
 * | connector-directory | `/workspace/settings/connectors/directory` (admin)                    |
 * | connector-listing   | `/workspace/settings/connectors/directory/set-up` (admin)             |
 * | moved-to-skills     | `/workspace/skills`                                                   |
 *
 * `moved-to-skills` is every address the old skill screens had: a person's own skills, one agent's, and Admin › Skills
 * for anyone but an admin. Skills have a page of their own in the workspace now, so `App` goes there instead.
 *
 * `…/<id>/edit` is read before `new`, so an id that is literally `new`, `workspace`, `agents`, `requests` or
 * `directory` still has an edit link.
 */
import { FIRST_SETTINGS_TAB, type AdminTabId } from '@/components/admin/AdminSidebar';
import { ADMIN_ONLY_TABS, ADMIN_PAGES } from '@/components/admin/admin-page';
import { parseIdSegment, parseWorkspaceRoute, workspaceRoutePath } from './workspace-route';

export type RoutineCategory = 'scheduled' | 'self-improvement' | 'defaults';

export type SettingsRoute =
  | { kind: 'settings'; tab: AdminTabId; category?: RoutineCategory }
  | { kind: 'routine-new'; agentId: string }
  | { kind: 'routine-edit'; agentId: string; routineId: string }
  | { kind: 'default-routine-new' }
  | { kind: 'default-routine-edit'; id: string }
  | { kind: 'workspace-skill-new' }
  | { kind: 'workspace-skill-edit'; skillId: string }
  | { kind: 'agent-new' }
  | { kind: 'agent-edit'; agentId: string }
  | { kind: 'connector-new'; form: 'remote' | 'general' }
  | { kind: 'connector-edit'; connectorId: string }
  | { kind: 'connector-request'; connectorId: string }
  | { kind: 'connector-directory' }
  | { kind: 'connector-listing' }
  | { kind: 'moved-to-skills' };

export const SETTINGS_ROOT_PATH = '/workspace/settings';

/** What a Settings path means when it names no tab, or one this shell doesn't know. */
const DEFAULT: SettingsRoute = { kind: 'settings', tab: FIRST_SETTINGS_TAB };
const ROUTINES: SettingsRoute = { kind: 'settings', tab: 'routines' };
const SKILLS: SettingsRoute = { kind: 'settings', tab: 'skills' };
const AGENTS: SettingsRoute = { kind: 'settings', tab: 'agents' };
const CONNECTORS: SettingsRoute = { kind: 'settings', tab: 'connectors' };
const DEFAULTS: SettingsRoute = { kind: 'settings', tab: 'routines', category: 'defaults' };
const MOVED: SettingsRoute = { kind: 'moved-to-skills' };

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

/** Read the part after `/workspace/settings/skills`: the company's skills, or where a person's own used to be. */
function parseSkills(rest: readonly (string | undefined)[]): SettingsRoute {
  const [first, second, third, fourth] = rest;
  if (first === 'workspace' && second !== 'edit') {
    if (third === 'edit' && fourth === undefined) {
      const skillId = second === undefined ? null : parseIdSegment(second);
      return skillId === null ? SKILLS : { kind: 'workspace-skill-edit', skillId };
    }
    return second === 'new' && third === undefined ? { kind: 'workspace-skill-new' } : SKILLS;
  }
  // `…/new`, `…/<skillId>/edit` and `…/agents/<agentId>/new`.
  const old =
    (first === 'new' && second === undefined) ||
    (first !== undefined && second === 'edit' && third === undefined) ||
    (first === 'agents' && second !== undefined && third === 'new' && fourth === undefined);
  return old ? MOVED : SKILLS;
}

/** Read the part after `/workspace/settings/agents`. */
function parseAgents(rest: readonly (string | undefined)[]): SettingsRoute {
  const [first, second, third, fourth, fifth] = rest;
  if (first === undefined) return AGENTS;
  if (second === 'edit' && third === undefined) {
    const agentId = parseIdSegment(first);
    return agentId === null ? AGENTS : { kind: 'agent-edit', agentId };
  }
  if (first === 'new' && second === undefined) return { kind: 'agent-new' };
  if (second === 'authored' && third !== undefined && fourth === 'promote' && fifth === undefined) return MOVED;
  return AGENTS;
}

/** Read the part after `/workspace/settings/connectors`. */
function parseConnectors(rest: readonly (string | undefined)[]): SettingsRoute {
  const [first, second, third, fourth] = rest;
  if (first === undefined) return CONNECTORS;
  // `…/<id>/edit` first: a connector whose id is literally `new`, `requests` or `directory` is `…/<id>/edit`.
  if (second === 'edit' && third === undefined) {
    const connectorId = parseIdSegment(first);
    return connectorId === null ? CONNECTORS : { kind: 'connector-edit', connectorId };
  }
  if (first === 'new') {
    if (second === undefined) return { kind: 'connector-new', form: 'remote' };
    return second === 'general' && third === undefined ? { kind: 'connector-new', form: 'general' } : CONNECTORS;
  }
  if (first === 'directory') {
    if (second === undefined) return { kind: 'connector-directory' };
    return second === 'set-up' && third === undefined ? { kind: 'connector-listing' } : CONNECTORS;
  }
  if (first === 'requests' && second !== undefined && third === 'set-up' && fourth === undefined) {
    const connectorId = parseIdSegment(second);
    return connectorId === null ? CONNECTORS : { kind: 'connector-request', connectorId };
  }
  return CONNECTORS;
}

/** Read a browser pathname as a Settings route, or `null` if it isn't a Settings path. Never throws. */
export function parseSettingsRoute(pathname: string): SettingsRoute | null {
  const segments = pathname.split('/').filter((s) => s.length > 0);
  if (segments[0] !== 'workspace' || segments[1] !== 'settings') return null;
  const tab = segments[2];
  if (tab === undefined || !isTab(tab)) return DEFAULT;
  if (tab === 'routines') return parseRoutines(segments.slice(3));
  if (tab === 'skills') return parseSkills(segments.slice(3));
  if (tab === 'agents') return parseAgents(segments.slice(3));
  if (tab === 'connectors') return parseConnectors(segments.slice(3));
  return { kind: 'settings', tab };
}

/** The canonical path for a route: one URL per view. */
export function settingsRoutePath(route: SettingsRoute): string {
  const routines = `${SETTINGS_ROOT_PATH}/routines`;
  const skills = `${SETTINGS_ROOT_PATH}/skills`;
  const agents = `${SETTINGS_ROOT_PATH}/agents`;
  const connectors = `${SETTINGS_ROOT_PATH}/connectors`;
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
    case 'workspace-skill-new':
      return `${skills}/workspace/new`;
    case 'workspace-skill-edit':
      return `${skills}/workspace/${encodeURIComponent(route.skillId)}/edit`;
    case 'agent-new':
      return `${agents}/new`;
    case 'agent-edit':
      return `${agents}/${encodeURIComponent(route.agentId)}/edit`;
    case 'connector-new':
      return route.form === 'general' ? `${connectors}/new/general` : `${connectors}/new`;
    case 'connector-edit':
      return `${connectors}/${encodeURIComponent(route.connectorId)}/edit`;
    case 'connector-request':
      return `${connectors}/requests/${encodeURIComponent(route.connectorId)}/set-up`;
    case 'connector-directory':
      return `${connectors}/directory`;
    case 'connector-listing':
      return `${connectors}/directory/set-up`;
    case 'moved-to-skills':
      return workspaceRoutePath({ kind: 'skills' });
  }
}

/** The Settings nav item an address belongs to: its own tab, or the one whose editor it is. */
export function settingsRouteTab(route: SettingsRoute): AdminTabId {
  switch (route.kind) {
    case 'settings':
      return route.tab;
    case 'routine-new':
    case 'routine-edit':
    case 'default-routine-new':
    case 'default-routine-edit':
      return 'routines';
    case 'workspace-skill-new':
    case 'workspace-skill-edit':
    case 'moved-to-skills':
      return 'skills';
    case 'agent-new':
    case 'agent-edit':
      return 'agents';
    case 'connector-new':
    case 'connector-edit':
    case 'connector-request':
    case 'connector-directory':
    case 'connector-listing':
      return 'connectors';
    default: {
      const unreachable: never = route;
      return unreachable;
    }
  }
}

/**
 * The route this person may see for `route`. A tab this shell doesn't know, or an admin-only tab for anyone else, is
 * the default tab; a Workspace defaults page for a non-admin is the nearest page they can open, Routines; and Admin ›
 * Skills is the workspace's own Skills page. A connector page belongs to the admin-only Connectors tab, so for anyone
 * else it is the default tab, as that tab is. The server enforces every admin route on its own; this only keeps the nav
 * honest.
 */
export function allowedSettingsRoute(route: SettingsRoute, isAdmin: boolean): SettingsRoute {
  if (route.kind === 'settings' && !isTab(route.tab)) return DEFAULT;
  if (isAdmin) return route;
  const tab = settingsRouteTab(route);
  if (tab === 'skills') return MOVED;
  if (ADMIN_ONLY_TABS.has(tab)) return DEFAULT;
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
