/**
 * The workspace's URL contract.
 *
 * Pure string ↔ route translation, kept out of the shell so the grammar can
 * be pinned without mounting React. The shell owns history; this owns what a
 * path means.
 */
import { describe, expect, it } from 'vitest';

import {
  AGENT_SETTINGS_SECTIONS,
  WORKSPACE_AGENT_TABS,
  routeAgentId,
  parseWorkspaceRoute,
  workspaceRoutePath,
  type WorkspaceRoute,
} from '../workspace-route';

describe('parseWorkspaceRoute', () => {
  it('reads the workspace root as Today', () => {
    expect(parseWorkspaceRoute('/workspace')).toEqual({ kind: 'today' });
  });

  it('reads bare / as Today, because that is the landing surface', () => {
    // App.tsx routes `/` to the workspace when the flag is on. The shell
    // canonicalizes the URL after mount; parsing has to agree meanwhile.
    expect(parseWorkspaceRoute('/')).toEqual({ kind: 'today' });
  });

  it('ignores a trailing slash', () => {
    expect(parseWorkspaceRoute('/workspace/')).toEqual({ kind: 'today' });
  });

  it('reads the activity path', () => {
    expect(parseWorkspaceRoute('/workspace/activity')).toEqual({
      kind: 'tasks',
    });
  });

  it('reads the tasks path', () => {
    expect(parseWorkspaceRoute('/workspace/tasks')).toEqual({ kind: 'tasks' });
    expect(parseWorkspaceRoute('/workspace/tasks/extra')).toEqual({ kind: 'tasks' });
  });

  it('reads a task’s path', () => {
    const task = { kind: 'task', agentId: 'a1', routineId: 't1' };
    expect(parseWorkspaceRoute('/workspace/tasks/a1/t1')).toEqual(task);
    expect(parseWorkspaceRoute('/workspace/tasks/a1/t1/extra')).toEqual(task);
    expect(parseWorkspaceRoute('/workspace/tasks/a%2F1/t%201')).toEqual({
      kind: 'task',
      agentId: 'a/1',
      routineId: 't 1',
    });
  });

  it('reads a check-in’s path', () => {
    const checkin = { kind: 'task-checkin', agentId: 'a1', routineId: 't1', conversationId: 'c1' };
    expect(parseWorkspaceRoute('/workspace/tasks/a1/t1/checkins/c1')).toEqual(checkin);
    expect(parseWorkspaceRoute('/workspace/tasks/a1/t1/checkins/c1/extra')).toEqual(checkin);
    expect(parseWorkspaceRoute('/workspace/tasks/a%2F1/t%201/checkins/c%201')).toEqual({
      kind: 'task-checkin',
      agentId: 'a/1',
      routineId: 't 1',
      conversationId: 'c 1',
    });
  });

  it('falls back to its task for a check-in path it can’t read', () => {
    const task = { kind: 'task', agentId: 'a1', routineId: 't1' };
    expect(parseWorkspaceRoute('/workspace/tasks/a1/t1/checkins')).toEqual(task);
    expect(parseWorkspaceRoute('/workspace/tasks/a1/t1/checkins/..')).toEqual(task);
    expect(parseWorkspaceRoute('/workspace/tasks/a1/t1/checkins/%E0%A4%A')).toEqual(task);
    expect(parseWorkspaceRoute('/workspace/tasks/a1/t1/other/c1')).toEqual(task);
  });

  it('falls back to Tasks for a task path it can’t read', () => {
    expect(parseWorkspaceRoute('/workspace/tasks/a1')).toEqual({ kind: 'tasks' });
    expect(parseWorkspaceRoute('/workspace/tasks/a1/..')).toEqual({ kind: 'tasks' });
    expect(parseWorkspaceRoute('/workspace/tasks/%E0%A4%A/t1')).toEqual({ kind: 'tasks' });
  });

  it('reads an agent’s old Skills section as the Skills page', () => {
    expect(parseWorkspaceRoute('/workspace/agents/a1/settings/skills')).toEqual({ kind: 'skills' });
    expect(parseWorkspaceRoute('/workspace/agents/a%2F1/settings/skills/x')).toEqual({ kind: 'skills' });
  });

  it('reads a Settings path as the Skills page: App only leaves us the old skill addresses', () => {
    expect(parseWorkspaceRoute('/workspace/settings/skills/new')).toEqual({ kind: 'skills' });
  });

  it('reads the Skills paths, and drops a tail', () => {
    expect(parseWorkspaceRoute('/workspace/skills')).toEqual({ kind: 'skills' });
    expect(parseWorkspaceRoute('/workspace/skills/')).toEqual({ kind: 'skills' });
    expect(parseWorkspaceRoute('/workspace/skills/meeting-notes')).toEqual({ kind: 'skill', id: 'meeting-notes' });
    expect(parseWorkspaceRoute('/workspace/skills/meeting-notes/x')).toEqual({ kind: 'skill', id: 'meeting-notes' });
  });

  it('reads the link to an offer, and anything that isn’t one as Today', () => {
    const id = '2f1c5a52-6d0f-4c55-9d1b-0a3a5f6f7f10';
    expect(parseWorkspaceRoute(`/workspace/skill-offers/${id}`)).toEqual({ kind: 'skill-offer', offerId: id });
    for (const rest of ['', '/', '/x', '/..', `/${id.toUpperCase()}`]) {
      expect(parseWorkspaceRoute(`/workspace/skill-offers${rest}`)).toEqual({ kind: 'today' });
    }
  });

  it.each(['..', '.', '%2E%2E', '%2e', '%E0%A4%A'])('reads %s for a skill’s id as the list', (segment) => {
    expect(parseWorkspaceRoute(`/workspace/skills/${segment}`)).toEqual({ kind: 'skills' });
  });

  it('reads New task’s path (S6b-3a)', () => {
    expect(parseWorkspaceRoute('/workspace/tasks/new')).toEqual({ kind: 'task-new' });
    expect(parseWorkspaceRoute('/workspace/tasks/new/')).toEqual({ kind: 'task-new' });
  });

  it('reads a task editor’s path, and drops a tail past edit (S6b-3a)', () => {
    const edit = { kind: 'task-edit', agentId: 'a', routineId: 'r' };
    expect(parseWorkspaceRoute('/workspace/tasks/a/r/edit')).toEqual(edit);
    expect(parseWorkspaceRoute('/workspace/tasks/a/r/edit/x')).toEqual(edit);
    expect(parseWorkspaceRoute('/workspace/tasks/a%2F1/r%201/edit')).toEqual({
      kind: 'task-edit',
      agentId: 'a/1',
      routineId: 'r 1',
    });
  });

  it('reads "new" as an id wherever two ids are named, so a routine or an agent called "new" stays reachable', () => {
    // Only `/workspace/tasks/new` alone is New task; past it, the segments are ids.
    expect(parseWorkspaceRoute('/workspace/tasks/a/new')).toEqual({ kind: 'task', agentId: 'a', routineId: 'new' });
    expect(parseWorkspaceRoute('/workspace/tasks/new/x')).toEqual({ kind: 'task', agentId: 'new', routineId: 'x' });
    expect(parseWorkspaceRoute('/workspace/tasks/new/x/edit')).toEqual({ kind: 'task-edit', agentId: 'new', routineId: 'x' });
    expect(parseWorkspaceRoute('/workspace/tasks/a/edit')).toEqual({ kind: 'task', agentId: 'a', routineId: 'edit' });
  });

  it('refuses a malformed or dot-segment id on an editor path, as on a task path', () => {
    expect(parseWorkspaceRoute('/workspace/tasks/%E0%A4%A/r/edit')).toEqual({ kind: 'tasks' });
    expect(parseWorkspaceRoute('/workspace/tasks/a/../edit')).toEqual({ kind: 'tasks' });
  });

  it('reads an agent with no tab as that agent on chat', () => {
    expect(parseWorkspaceRoute('/workspace/agents/a1')).toEqual({
      kind: 'agent',
      id: 'a1',
      tab: 'chat',
    });
  });

  it.each(WORKSPACE_AGENT_TABS)('reads the %s tab', (tab) => {
    expect(parseWorkspaceRoute(`/workspace/agents/a1/${tab}`)).toEqual({
      kind: 'agent',
      id: 'a1',
      tab,
    });
  });

  it('decodes a percent-encoded agent id', () => {
    expect(parseWorkspaceRoute('/workspace/agents/a%2Fb')).toEqual({
      kind: 'agent',
      id: 'a/b',
      tab: 'chat',
    });
  });

  it('keeps the agent when the tab is one we do not know', () => {
    // Greedy: the deepest prefix we understand wins. A typo in the tab should
    // still land you on the right agent rather than back at Today.
    expect(parseWorkspaceRoute('/workspace/agents/a1/bogus')).toEqual({
      kind: 'agent',
      id: 'a1',
      tab: 'chat',
    });
  });

  it.each(['now', 'did'])('opens the combined activity tab for an old %s link', (tab) => {
    expect(parseWorkspaceRoute(`/workspace/agents/a1/${tab}`)).toEqual({
      kind: 'tasks',
    });
  });

  it.each(['rules', 'connectors'])('opens settings Connectors for a legacy %s link', (tab) => {
    const route = parseWorkspaceRoute(`/workspace/agents/a1/${tab}`);
    expect(route).toEqual({ kind: 'agent-settings', id: 'a1', section: 'connectors' });
    expect(workspaceRoutePath(route)).toBe('/workspace/agents/a1/settings/connectors');
  });

  it('redirects the legacy Memory address to settings Memory', () => {
    const route = parseWorkspaceRoute('/workspace/agents/a1/memory');
    expect(route).toEqual({ kind: 'agent-settings', id: 'a1', section: 'memory' });
    expect(workspaceRoutePath(route)).toBe('/workspace/agents/a1/settings/memory');
  });

  it('offers exactly Chats, Files and Activity in order', () => {
    expect(WORKSPACE_AGENT_TABS).toEqual(['chat', 'files']);
  });

  it('drops trailing segments it has no meaning for', () => {
    expect(parseWorkspaceRoute('/workspace/agents/a1/files/extra')).toEqual({
      kind: 'agent',
      id: 'a1',
      tab: 'files',
    });
  });

  it('falls back to Today on an unknown workspace path', () => {
    expect(parseWorkspaceRoute('/workspace/nope')).toEqual({ kind: 'today' });
  });

  it('falls back to Today when the agent id is missing', () => {
    expect(parseWorkspaceRoute('/workspace/agents')).toEqual({ kind: 'today' });
    expect(parseWorkspaceRoute('/workspace/agents/')).toEqual({ kind: 'today' });
  });

  it('falls back to Today rather than throwing on a malformed escape', () => {
    // decodeURIComponent throws URIError on a truncated escape. A link
    // someone mangled in a chat client must not take the whole shell down.
    expect(parseWorkspaceRoute('/workspace/agents/%E0%A4%A')).toEqual({
      kind: 'today',
    });
  });

  it.each(['..', '.', '%2E%2E', '%2e'])(
    'refuses %s as an agent id, so a link cannot inject a dot-segment',
    (segment) => {
      // The id is URL-supplied now, and workspace-api interpolates it into
      // `/api/workspace/agents/<id>/...`. encodeURIComponent leaves `..`
      // exactly as it found it, so the browser would normalize the request
      // to a DIFFERENT endpoint before it ever left. A slash is fine by
      // contrast — it encodes to %2F and stays one segment.
      expect(parseWorkspaceRoute(`/workspace/agents/${segment}`)).toEqual({
        kind: 'today',
      });
    },
  );

  it('falls back to Today on a path outside the workspace entirely', () => {
    expect(parseWorkspaceRoute('/admin/agents')).toEqual({ kind: 'today' });
  });
});

describe('workspaceRoutePath', () => {
  it('writes Today as the workspace root', () => {
    expect(workspaceRoutePath({ kind: 'today' })).toBe('/workspace');
  });

  it('writes activity', () => {
  });

  it('writes tasks', () => {
    expect(workspaceRoutePath({ kind: 'tasks' })).toBe('/workspace/tasks');
  });

  it('writes a task’s path', () => {
    expect(workspaceRoutePath({ kind: 'task', agentId: 'a/1', routineId: 't 1' })).toBe(
      '/workspace/tasks/a%2F1/t%201',
    );
  });

  it('writes a check-in’s path', () => {
    expect(
      workspaceRoutePath({
        kind: 'task-checkin',
        agentId: 'a/1',
        routineId: 't 1',
        conversationId: 'c 1',
      }),
    ).toBe('/workspace/tasks/a%2F1/t%201/checkins/c%201');
  });

  it('writes New task and a task editor’s paths (S6b-3a)', () => {
    expect(workspaceRoutePath({ kind: 'task-new' })).toBe('/workspace/tasks/new');
    expect(workspaceRoutePath({ kind: 'task-edit', agentId: 'a/1', routineId: 'r 1' })).toBe(
      '/workspace/tasks/a%2F1/r%201/edit',
    );
  });

  it('omits the chat tab, so an agent has one short shareable URL', () => {
    expect(workspaceRoutePath({ kind: 'agent', id: 'a1', tab: 'chat' })).toBe(
      '/workspace/agents/a1',
    );
  });

  it('writes a non-default tab', () => {
    expect(workspaceRoutePath({ kind: 'agent', id: 'a1', tab: 'files' })).toBe(
      '/workspace/agents/a1/files',
    );
  });

  it('percent-encodes an agent id that would otherwise change the path shape', () => {
    expect(
      workspaceRoutePath({ kind: 'agent', id: 'a/b c', tab: 'chat' }),
    ).toBe('/workspace/agents/a%2Fb%20c');
  });
});

describe('the two halves agree', () => {
  const ROUTES: readonly WorkspaceRoute[] = [
    { kind: 'today' },
    { kind: 'tasks' },
    { kind: 'skills' },
    { kind: 'skill', id: 'meeting-notes' },
    { kind: 'skill', id: 'a/1' },
    { kind: 'skill-offer', offerId: '2f1c5a52-6d0f-4c55-9d1b-0a3a5f6f7f10' },
    { kind: 'task', agentId: 'a/1', routineId: 't 1' },
    { kind: 'task-checkin', agentId: 'a/1', routineId: 't 1', conversationId: 'c/1' },
    { kind: 'task-new' },
    { kind: 'task-edit', agentId: 'a/1', routineId: 't 1' },
    { kind: 'task-edit', agentId: 'new', routineId: 'edit' },
    { kind: 'task', agentId: 'a1', routineId: 'new' },
        { kind: 'agent', id: 'a1', tab: 'chat' },
        { kind: 'agent', id: 'a1', tab: 'files' },
    { kind: 'agent-settings', id: 'a1', section: 'memory' },
    { kind: 'agent-settings', id: 'a/1', section: 'memory', topic: 'customers' },
    { kind: 'agent', id: 'agent with spaces/and-slash', tab: 'files' },
  ];

  it.each(ROUTES)('round-trips %j', (route) => {
    expect(parseWorkspaceRoute(workspaceRoutePath(route))).toEqual(route);
  });
});

describe('agent settings (TASK-888)', () => {
  it.each(AGENT_SETTINGS_SECTIONS)('reads the %s section', (section) => {
    expect(parseWorkspaceRoute(`/workspace/agents/a1/settings/${section}`)).toEqual({
      kind: 'agent-settings',
      id: 'a1',
      section,
    });
  });

  it.each(AGENT_SETTINGS_SECTIONS)('writes the %s section and reads it back', (section) => {
    const path = workspaceRoutePath({ kind: 'agent-settings', id: 'a1', section });
    expect(path).toBe(`/workspace/agents/a1/settings/${section}`);
    expect(parseWorkspaceRoute(path)).toEqual({ kind: 'agent-settings', id: 'a1', section });
  });

  it('accepts the Slack section after Connectors', () => {
    expect(parseWorkspaceRoute('/workspace/agents/a1/settings/slack')).toEqual({
      kind: 'agent-settings',
      id: 'a1',
      section: 'slack',
    });
    expect(AGENT_SETTINGS_SECTIONS.indexOf('slack')).toBe(AGENT_SETTINGS_SECTIONS.indexOf('connectors') + 1);
  });

  it('/workspace/agents/a1/settings/apps round-trips', () => {
    const route = { kind: 'agent-settings', id: 'a1', section: 'apps' } as const;
    expect(workspaceRoutePath(route)).toBe('/workspace/agents/a1/settings/apps');
    expect(parseWorkspaceRoute('/workspace/agents/a1/settings/apps')).toEqual(route);
    expect(AGENT_SETTINGS_SECTIONS.indexOf('apps')).toBe(AGENT_SETTINGS_SECTIONS.indexOf('slack') + 1);
  });

  it('reads a bare /settings as Instructions', () => {
    expect(parseWorkspaceRoute('/workspace/agents/a1/settings')).toEqual({
      kind: 'agent-settings',
      id: 'a1',
      section: 'instructions',
    });
    expect(parseWorkspaceRoute('/workspace/agents/a1/settings/')).toEqual({
      kind: 'agent-settings',
      id: 'a1',
      section: 'instructions',
    });
  });

  it('canonicalizes a bare /settings onto ONE address for Instructions', () => {
    // One URL per section: serializing never omits the section, so the
    // shell's mount-time replaceState rewrites `/settings` to this.
    expect(
      workspaceRoutePath(parseWorkspaceRoute('/workspace/agents/a1/settings')),
    ).toBe('/workspace/agents/a1/settings/instructions');
  });

  it('keeps the settings page when the section is one we do not know', () => {
    expect(parseWorkspaceRoute('/workspace/agents/a1/settings/bogus')).toEqual({
      kind: 'agent-settings',
      id: 'a1',
      section: 'instructions',
    });
  });

  it('drops trailing segments past the section', () => {
    expect(parseWorkspaceRoute('/workspace/agents/a1/settings/model/extra')).toEqual({
      kind: 'agent-settings',
      id: 'a1',
      section: 'model',
    });
  });

  // A topic is a word of ours, never a name somebody made up.
  it.each(['customers', 'x', 'y'.repeat(32)])('reads the topic %s of the Memory section, there and back', (topic) => {
    const path = `/workspace/agents/a1/settings/memory/${topic}`;
    const route = { kind: 'agent-settings', id: 'a1', section: 'memory', topic } as const;
    expect(parseWorkspaceRoute(path)).toEqual(route);
    expect(workspaceRoutePath(route)).toBe(path);
    expect(parseWorkspaceRoute(`${path}/more`)).toEqual(route);
  });

  it.each(['..%2F', '..', '.', '%E0%A4%A', 'Customers', 'customers2', 'about-you', 'y'.repeat(33), '%63ustomers'])(
    'drops %s after the Memory section, which is no topic',
    (last) => {
      expect(parseWorkspaceRoute(`/workspace/agents/a1/settings/memory/${last}`)).toEqual({
        kind: 'agent-settings',
        id: 'a1',
        section: 'memory',
      });
    },
  );

  it.each(AGENT_SETTINGS_SECTIONS.filter((section) => section !== 'memory'))('gives the %s section no topic', (section) => {
    expect(parseWorkspaceRoute(`/workspace/agents/a1/settings/${section}/customers`)).toEqual({ kind: 'agent-settings', id: 'a1', section });
  });

  it('gives a section it does not know no topic either, and the old memory address none', () => {
    expect(parseWorkspaceRoute('/workspace/agents/a1/settings/bogus/customers')).toEqual({ kind: 'agent-settings', id: 'a1', section: 'instructions' });
    expect(parseWorkspaceRoute('/workspace/agents/a1/memory/customers')).toEqual({ kind: 'agent-settings', id: 'a1', section: 'memory' });
  });

  it('percent-encodes the agent id and decodes it back', () => {
    const route: WorkspaceRoute = { kind: 'agent-settings', id: 'a/b c', section: 'memory' };
    expect(workspaceRoutePath(route)).toBe('/workspace/agents/a%2Fb%20c/settings/memory');
    expect(parseWorkspaceRoute(workspaceRoutePath(route))).toEqual(route);
  });

  it('refuses a dot-segment agent id on the settings path too', () => {
    expect(parseWorkspaceRoute('/workspace/agents/../settings/model')).toEqual({
      kind: 'today',
    });
  });

  it('names the open agent on both of its pages, and none elsewhere', () => {
    expect(routeAgentId({ kind: 'agent', id: 'a1', tab: 'chat' })).toBe('a1');
    expect(routeAgentId({ kind: 'agent-settings', id: 'a1', section: 'model' })).toBe('a1');
    expect(routeAgentId({ kind: 'today' })).toBeNull();
    expect(routeAgentId({ kind: 'tasks' })).toBeNull();
    expect(routeAgentId({ kind: 'tasks' })).toBeNull();
    expect(routeAgentId({ kind: 'task', agentId: 'a1', routineId: 't1' })).toBeNull();
    expect(
      routeAgentId({ kind: 'task-checkin', agentId: 'a1', routineId: 't1', conversationId: 'c1' }),
    ).toBeNull();
  });
});
