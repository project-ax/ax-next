/**
 * The workspace's URL contract — what a path means, and what a view is called.
 *
 * The shell used to hold its route in component state with no URL sync, so a
 * reload always landed on Today, nothing was linkable, and Back skipped the
 * whole workspace in one jump. That was fine while the workspace was an
 * opt-in preview at a URL you had to know; TASK-324 made it the landing
 * surface, at which point every reload became a context loss.
 *
 * Kept pure and separate from the shell on purpose: the grammar is the part
 * worth pinning, and pinning it here needs no React and no history stub.
 * `WorkspaceShell` owns the history calls; this owns the translation.
 *
 * Parsing is deliberately lenient — the deepest prefix we understand wins,
 * and a tail we don't understand is dropped. A link with a typo in the tab
 * should still open the right agent. The one thing it is strict about is the
 * agent, routine and skill ids: see `parseIdSegment`.
 */

/** The tabs an agent view offers, in the order they appear. */
export const WORKSPACE_AGENT_TABS = ['chat', 'files'] as const;

export type AgentTab = (typeof WORKSPACE_AGENT_TABS)[number];

/**
 * The tab an agent URL means when it names no tab. Serializing omits it, so
 * `/workspace/agents/<id>` is the short "open this agent" link.
 */
const DEFAULT_TAB: AgentTab = 'chat';

/**
 * The sections of an agent's settings page, in the order its nav lists them
 * (TASK-888). A full page rather than a dialog on purpose: connector sign-in
 * round-trips need a real URL to come back to.
 */
export const AGENT_SETTINGS_SECTIONS = [
  'instructions',
  // TASK-1247: who can use the agent and who owns it.
  'sharing',
  'model',
  'connectors',
  'slack',
  'apps',
  'memory',
  'routines',
] as const;

export type AgentSettingsSection = (typeof AGENT_SETTINGS_SECTIONS)[number];

/**
 * The section `/settings` means when it names none, or names one we do not
 * know. Unlike the default TAB, serializing always spells it out: each section
 * has exactly one address, so a bare `/settings` canonicalizes onto
 * `/settings/instructions` rather than being a second spelling of it.
 */
export const DEFAULT_SETTINGS_SECTION: AgentSettingsSection = 'instructions';

export type WorkspaceRoute =
  | { kind: 'today' }
  | { kind: 'tasks' }
  | { kind: 'skills' }
  | { kind: 'skill'; id: string }
  // A skill an agent offered: where the link in Slack leads.
  | { kind: 'skill-offer'; offerId: string }
  | { kind: 'task'; agentId: string; routineId: string }
  // S6b-3a: the task editor on a page, for a new task and for one that's saved.
  | { kind: 'task-new' }
  | { kind: 'task-edit'; agentId: string; routineId: string }
  | { kind: 'task-checkin'; agentId: string; routineId: string; conversationId: string }
  | { kind: 'agent'; id: string; tab: AgentTab }
  // `topic`: one topic of the Memory pages, in the `memory` section only.
  | { kind: 'agent-settings'; id: string; section: AgentSettingsSection; topic?: string };

/**
 * The agent a route is ABOUT, on either of its two pages, or `null`.
 *
 * The settings page and the chat are one mounted agent view (the shell keeps
 * it mounted across the switch so a conversation in flight survives), so
 * anything asking "which agent is open" asks this rather than `kind`.
 */
export function routeAgentId(route: WorkspaceRoute): string | null {
  return route.kind === 'agent' || route.kind === 'agent-settings' ? route.id : null;
}

/** Where the workspace lives. `/` is an alias the shell canonicalizes away. */
export const WORKSPACE_ROOT_PATH = '/workspace';

const TODAY: WorkspaceRoute = { kind: 'today' };

function isSettingsSection(segment: string): segment is AgentSettingsSection {
  return (AGENT_SETTINGS_SECTIONS as readonly string[]).includes(segment);
}

/** A topic's id is a word of `@ax/memory`'s own. Whether there is such a topic, the page says. */
function isMemoryTopic(segment: string): boolean {
  return /^[a-z]{1,32}$/.test(segment);
}

function isAgentTab(segment: string): segment is AgentTab {
  return (WORKSPACE_AGENT_TABS as readonly string[]).includes(segment);
}

/**
 * Decode one path segment into an agent, routine or skill id (it guards them
 * all), or `null` if it can't be one.
 *
 * Two refusals, both about a link someone else wrote:
 *
 * - A malformed escape (`%E0%A4%A`) makes `decodeURIComponent` throw, and an
 *   uncaught URIError here would blank the whole shell.
 * - A dot-segment is refused because this id is interpolated into
 *   `/api/workspace/agents/<id>/...` by `workspace-api`, and
 *   `encodeURIComponent('..')` returns `'..'` unchanged — so the browser
 *   would normalize the request onto a DIFFERENT endpoint before sending it.
 *   A slash needs no such guard: it encodes to `%2F` and stays one segment.
 */
export function parseIdSegment(segment: string): string | null {
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    return null;
  }
  if (id.length === 0) return null;
  if (id === '.' || id === '..') return null;
  return id;
}

export function isSkillOfferId(id: string): boolean {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
}

/**
 * Whether a path is exactly the link to an offer. The sign-in return (`lib/auth.ts`) trusts this and nothing else, so
 * it takes no trailing slash, query or escape.
 */
export function isSkillOfferPath(pathname: string): boolean {
  const start = `${WORKSPACE_ROOT_PATH}/skill-offers/`;
  return pathname.startsWith(start) && isSkillOfferId(pathname.slice(start.length));
}

/** Read a browser pathname as a workspace route. Never throws. */
export function parseWorkspaceRoute(pathname: string): WorkspaceRoute {
  const segments = pathname.split('/').filter((s) => s.length > 0);

  // `/` — App.tsx renders the workspace there when the flag is on.
  if (segments.length === 0) return TODAY;
  if (segments[0] !== 'workspace') return TODAY;

  const [, section, third, fourth, fifth, sixth] = segments;
  if (section === undefined) return TODAY;
  if (section === 'tasks') {
    // `/workspace/tasks/<agentId>/<routineId>` is one task's page,
    // `…/checkins/<conversationId>` is one of its check-ins (TASK-911) and
    // `…/edit` is its editor (S6b-3a). `/workspace/tasks/new` alone is the New
    // task editor: with a second segment after it, `new` is read as an agent's
    // id like any other, so no id is shadowed. Anything else under `tasks` is
    // the list; a tail past the last id (or past `edit`) is dropped, and a
    // check-in path that can't be read is its task.
    if (third === 'new' && fourth === undefined) return { kind: 'task-new' };
    const agentId = third === undefined ? null : parseIdSegment(third);
    const routineId = fourth === undefined ? null : parseIdSegment(fourth);
    if (agentId !== null && routineId !== null) {
      if (fifth === 'edit') return { kind: 'task-edit', agentId, routineId };
      if (fifth === 'checkins' && sixth !== undefined) {
        const conversationId = parseIdSegment(sixth);
        if (conversationId !== null) {
          return { kind: 'task-checkin', agentId, routineId, conversationId };
        }
      }
      return { kind: 'task', agentId, routineId };
    }
    return { kind: 'tasks' };
  }
  if (section === 'activity') return { kind: 'tasks' };
  if (section === 'skills') {
    const id = third === undefined ? null : parseIdSegment(third);
    return id === null ? { kind: 'skills' } : { kind: 'skill', id };
  }
  if (section === 'skill-offers') {
    return third !== undefined && isSkillOfferId(third) ? { kind: 'skill-offer', offerId: third } : TODAY;
  }
  // `App` draws Settings itself. It leaves us only the old skill addresses (`moved-to-skills`).
  if (section === 'settings') return { kind: 'skills' };
  if (section !== 'agents' || third === undefined) return TODAY;

  const id = parseIdSegment(third);
  if (id === null) return TODAY;

  // Every agent has every skill now, so the section became a page.
  if (fourth === 'settings' && fifth === 'skills') return { kind: 'skills' };
  if (fourth === 'settings') {
    const settingsSection =
      fifth !== undefined && isSettingsSection(fifth) ? fifth : DEFAULT_SETTINGS_SECTION;
    if (fifth === 'memory' && sixth !== undefined && isMemoryTopic(sixth)) {
      return { kind: 'agent-settings', id, section: 'memory', topic: sixth };
    }
    return { kind: 'agent-settings', id, section: settingsSection };
  }

  // Bookmarks for the old permissions panel and its replacement connector
  // rail both land on the full settings section (TASK-889).
  if (fourth === 'connectors' || fourth === 'rules') {
    return { kind: 'agent-settings', id, section: 'connectors' };
  }

  if (fourth === 'memory') {
    return { kind: 'agent-settings', id, section: 'memory' };
  }

  if (fourth === 'activity' || fourth === 'now' || fourth === 'did') return {kind:'tasks'};
  const tab = fourth !== undefined && isAgentTab(fourth) ? fourth : DEFAULT_TAB;
  return { kind: 'agent', id, tab };
}

/** The canonical path for a route — one URL per view, so links are stable. */
export function workspaceRoutePath(route: WorkspaceRoute): string {
  switch (route.kind) {
    case 'today':
      return WORKSPACE_ROOT_PATH;
    case 'tasks':
      return `${WORKSPACE_ROOT_PATH}/tasks`;
    case 'skills':
      return `${WORKSPACE_ROOT_PATH}/skills`;
    case 'skill':
      return `${WORKSPACE_ROOT_PATH}/skills/${encodeURIComponent(route.id)}`;
    case 'skill-offer':
      return `${WORKSPACE_ROOT_PATH}/skill-offers/${route.offerId}`;
    case 'task':
      return `${WORKSPACE_ROOT_PATH}/tasks/${encodeURIComponent(route.agentId)}/${encodeURIComponent(route.routineId)}`;
    case 'task-new':
      return `${WORKSPACE_ROOT_PATH}/tasks/new`;
    case 'task-edit':
      return `${WORKSPACE_ROOT_PATH}/tasks/${encodeURIComponent(route.agentId)}/${encodeURIComponent(route.routineId)}/edit`;
    case 'task-checkin':
      return `${WORKSPACE_ROOT_PATH}/tasks/${encodeURIComponent(route.agentId)}/${encodeURIComponent(route.routineId)}/checkins/${encodeURIComponent(route.conversationId)}`;
    case 'agent': {
      const base = `${WORKSPACE_ROOT_PATH}/agents/${encodeURIComponent(route.id)}`;
      return route.tab === DEFAULT_TAB ? base : `${base}/${route.tab}`;
    }
    case 'agent-settings': {
      const base = `${WORKSPACE_ROOT_PATH}/agents/${encodeURIComponent(route.id)}/settings/${route.section}`;
      return route.topic === undefined ? base : `${base}/${route.topic}`;
    }
  }
}
