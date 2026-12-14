/**
 * Settings' URL contract (S6b-3a): what a `/workspace/settings/…` path means, and the one spelling each view has.
 *
 * Pure string ↔ route translation, like `workspace-route.test.ts`: App owns the history calls, this owns the grammar.
 */
import { describe, expect, it } from 'vitest';

import {
  SETTINGS_ROOT_PATH,
  allowedSettingsRoute,
  knownAppPath,
  parseSettingsRoute,
  settingsRoutePath,
  settingsRouteTab,
  type SettingsRoute,
} from '../settings-route';

const ROUTINES: SettingsRoute = { kind: 'settings', tab: 'routines' };
const SKILLS: SettingsRoute = { kind: 'settings', tab: 'skills' };
const AGENTS: SettingsRoute = { kind: 'settings', tab: 'agents' };
const CONNECTORS: SettingsRoute = { kind: 'settings', tab: 'connectors' };

/** path → route → canonical path. */
const TABLE: [path: string, route: SettingsRoute, canonical: string][] = [
  // settings, one per tab
  ['/workspace/settings/skills', SKILLS, '/workspace/settings/skills'],
  ['/workspace/settings/branding', { kind: 'settings', tab: 'branding' }, '/workspace/settings/branding'],
  ['/workspace/settings/model-config', { kind: 'settings', tab: 'model-config' }, '/workspace/settings/model-config'],
  ['/workspace/settings/slack', { kind: 'settings', tab: 'slack' }, '/workspace/settings/slack'],
  // Routines and its categories; `scheduled` is the default and is left off
  ['/workspace/settings/routines', ROUTINES, '/workspace/settings/routines'],
  ['/workspace/settings/routines/scheduled', ROUTINES, '/workspace/settings/routines'],
  [
    '/workspace/settings/routines/self-improvement',
    { kind: 'settings', tab: 'routines', category: 'self-improvement' },
    '/workspace/settings/routines/self-improvement',
  ],
  [
    '/workspace/settings/routines/defaults',
    { kind: 'settings', tab: 'routines', category: 'defaults' },
    '/workspace/settings/routines/defaults',
  ],
  ['/workspace/settings/routines/nope', ROUTINES, '/workspace/settings/routines'],
  // the editors
  [
    '/workspace/settings/routines/agents/a1/new',
    { kind: 'routine-new', agentId: 'a1' },
    '/workspace/settings/routines/agents/a1/new',
  ],
  [
    '/workspace/settings/routines/agents/a1/r1/edit',
    { kind: 'routine-edit', agentId: 'a1', routineId: 'r1' },
    '/workspace/settings/routines/agents/a1/r1/edit',
  ],
  // a routine whose id is literally `new`: `…/new/edit` is its editor, `…/new` is New routine
  [
    '/workspace/settings/routines/agents/a1/new/edit',
    { kind: 'routine-edit', agentId: 'a1', routineId: 'new' },
    '/workspace/settings/routines/agents/a1/new/edit',
  ],
  [
    '/workspace/settings/routines/defaults/new/edit',
    { kind: 'default-routine-edit', id: 'new' },
    '/workspace/settings/routines/defaults/new/edit',
  ],
  ['/workspace/settings/routines/defaults/new', { kind: 'default-routine-new' }, '/workspace/settings/routines/defaults/new'],
  [
    '/workspace/settings/routines/defaults/d1/edit',
    { kind: 'default-routine-edit', id: 'd1' },
    '/workspace/settings/routines/defaults/d1/edit',
  ],
  // lenient: a bare root and an unknown tab are Skills
  ['/workspace/settings', SKILLS, '/workspace/settings/skills'],
  ['/workspace/settings/', SKILLS, '/workspace/settings/skills'],
  ['/workspace/settings/nope', SKILLS, '/workspace/settings/skills'],
  // ids with an escaped slash round-trip
  [
    '/workspace/settings/routines/agents/a%2F1/r%2F1/edit',
    { kind: 'routine-edit', agentId: 'a/1', routineId: 'r/1' },
    '/workspace/settings/routines/agents/a%2F1/r%2F1/edit',
  ],
  [
    '/workspace/settings/routines/defaults/d%2F1/edit',
    { kind: 'default-routine-edit', id: 'd/1' },
    '/workspace/settings/routines/defaults/d%2F1/edit',
  ],
  // an editor path that can't be read is its tab: malformed escapes and dot-segments are refused
  ['/workspace/settings/routines/agents/%E0%A4%A/new', ROUTINES, '/workspace/settings/routines'],
  ['/workspace/settings/routines/agents/a1/%E0%A4%A/edit', ROUTINES, '/workspace/settings/routines'],
  ['/workspace/settings/routines/agents/../new', ROUTINES, '/workspace/settings/routines'],
  ['/workspace/settings/routines/agents/%2E%2E/new', ROUTINES, '/workspace/settings/routines'],
  ['/workspace/settings/routines/agents/a1/../edit', ROUTINES, '/workspace/settings/routines'],
  ['/workspace/settings/routines/agents/a1', ROUTINES, '/workspace/settings/routines'],
  [
    '/workspace/settings/routines/defaults/%E0%A4%A/edit',
    { kind: 'settings', tab: 'routines', category: 'defaults' },
    '/workspace/settings/routines/defaults',
  ],
  [
    '/workspace/settings/routines/defaults/../edit',
    { kind: 'settings', tab: 'routines', category: 'defaults' },
    '/workspace/settings/routines/defaults',
  ],
  // S6b-3b: skill, agent and Promote editors
  ['/workspace/settings/skills/new', { kind: 'skill-new' }, '/workspace/settings/skills/new'],
  ['/workspace/settings/skills/agents/a1/new', { kind: 'skill-new', agentId: 'a1' }, '/workspace/settings/skills/agents/a1/new'],
  ['/workspace/settings/skills/s1/edit', { kind: 'skill-edit', skillId: 's1' }, '/workspace/settings/skills/s1/edit'],
  ['/workspace/settings/skills/new/edit', { kind: 'skill-edit', skillId: 'new' }, '/workspace/settings/skills/new/edit'],
  ['/workspace/settings/skills/workspace/edit', { kind: 'skill-edit', skillId: 'workspace' }, '/workspace/settings/skills/workspace/edit'],
  ['/workspace/settings/skills/agents/edit', { kind: 'skill-edit', skillId: 'agents' }, '/workspace/settings/skills/agents/edit'],
  ['/workspace/settings/skills/workspace/new', { kind: 'workspace-skill-new' }, '/workspace/settings/skills/workspace/new'],
  ['/workspace/settings/skills/workspace/w1/edit', { kind: 'workspace-skill-edit', skillId: 'w1' }, '/workspace/settings/skills/workspace/w1/edit'],
  ['/workspace/settings/skills/workspace/new/edit', { kind: 'workspace-skill-edit', skillId: 'new' }, '/workspace/settings/skills/workspace/new/edit'],
  ['/workspace/settings/agents/new', { kind: 'agent-new' }, '/workspace/settings/agents/new'],
  ['/workspace/settings/agents/new/edit', { kind: 'agent-edit', agentId: 'new' }, '/workspace/settings/agents/new/edit'],
  ['/workspace/settings/agents/a1/edit', { kind: 'agent-edit', agentId: 'a1' }, '/workspace/settings/agents/a1/edit'],
  [
    '/workspace/settings/agents/a1/authored/d1/promote',
    { kind: 'skill-promote', agentId: 'a1', skillId: 'd1' },
    '/workspace/settings/agents/a1/authored/d1/promote',
  ],
  ['/workspace/settings/skills/%E0%A4%A/edit', SKILLS, '/workspace/settings/skills'],
  ['/workspace/settings/skills/../edit', SKILLS, '/workspace/settings/skills'],
  ['/workspace/settings/skills/agents/../new', SKILLS, '/workspace/settings/skills'],
  ['/workspace/settings/agents/%E0%A4%A/edit', AGENTS, '/workspace/settings/agents'],
  ['/workspace/settings/agents/a1', AGENTS, '/workspace/settings/agents'],
  ['/workspace/settings/agents/a1/authored/d1', AGENTS, '/workspace/settings/agents'],
  ['/workspace/settings/agents/a1/authored/../promote', AGENTS, '/workspace/settings/agents'],
  ['/workspace/settings/skills/a%2Fb/edit', { kind: 'skill-edit', skillId: 'a/b' }, '/workspace/settings/skills/a%2Fb/edit'],
  ['/workspace/settings/agents/a%2Fb/edit', { kind: 'agent-edit', agentId: 'a/b' }, '/workspace/settings/agents/a%2Fb/edit'],
  [
    '/workspace/settings/agents/a%2Fb/authored/d%2Fc/promote',
    { kind: 'skill-promote', agentId: 'a/b', skillId: 'd/c' },
    '/workspace/settings/agents/a%2Fb/authored/d%2Fc/promote',
  ],
  // S6b-3c: the connector editors and the directory
  ['/workspace/settings/connectors', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/new', { kind: 'connector-new', form: 'remote' }, '/workspace/settings/connectors/new'],
  [
    '/workspace/settings/connectors/new/general',
    { kind: 'connector-new', form: 'general' },
    '/workspace/settings/connectors/new/general',
  ],
  ['/workspace/settings/connectors/c1/edit', { kind: 'connector-edit', connectorId: 'c1' }, '/workspace/settings/connectors/c1/edit'],
  // `…/<id>/edit` first: a connector whose id is literally `new`, `directory` or `requests` still has an edit link
  ['/workspace/settings/connectors/new/edit', { kind: 'connector-edit', connectorId: 'new' }, '/workspace/settings/connectors/new/edit'],
  [
    '/workspace/settings/connectors/directory/edit',
    { kind: 'connector-edit', connectorId: 'directory' },
    '/workspace/settings/connectors/directory/edit',
  ],
  [
    '/workspace/settings/connectors/requests/edit',
    { kind: 'connector-edit', connectorId: 'requests' },
    '/workspace/settings/connectors/requests/edit',
  ],
  [
    '/workspace/settings/connectors/requests/c1/set-up',
    { kind: 'connector-request', connectorId: 'c1' },
    '/workspace/settings/connectors/requests/c1/set-up',
  ],
  ['/workspace/settings/connectors/directory', { kind: 'connector-directory' }, '/workspace/settings/connectors/directory'],
  ['/workspace/settings/connectors/directory/set-up', { kind: 'connector-listing' }, '/workspace/settings/connectors/directory/set-up'],
  // a connector path that can't be read is the Connectors tab
  ['/workspace/settings/connectors/%E0%A4%A/edit', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/../edit', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/%2E%2E/edit', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/requests/../set-up', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/requests/%E0%A4%A/set-up', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/c1', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/requests/c1', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/requests', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/new/nope', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/new/general/more', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/c1/edit/more', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/directory/nope', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/directory/set-up/more', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/requests/c1/set-up/more', CONNECTORS, '/workspace/settings/connectors'],
  ['/workspace/settings/connectors/a%2Fb/edit', { kind: 'connector-edit', connectorId: 'a/b' }, '/workspace/settings/connectors/a%2Fb/edit'],
  [
    '/workspace/settings/connectors/requests/a%2Fb/set-up',
    { kind: 'connector-request', connectorId: 'a/b' },
    '/workspace/settings/connectors/requests/a%2Fb/set-up',
  ],
];

describe('parseSettingsRoute / settingsRoutePath', () => {
  it.each(TABLE)('%s', (path, route, canonical) => {
    expect(parseSettingsRoute(path)).toEqual(route);
    expect(settingsRoutePath(route)).toBe(canonical);
    // The canonical path reads back as the same route: one spelling each.
    expect(parseSettingsRoute(canonical)).toEqual(route);
  });

  it('is null for a path that is not Settings', () => {
    expect(parseSettingsRoute('/workspace/tasks')).toBeNull();
    expect(parseSettingsRoute('/workspace')).toBeNull();
    expect(parseSettingsRoute('/')).toBeNull();
    expect(parseSettingsRoute('/workspace/agents/a1/settings')).toBeNull();
    expect(parseSettingsRoute('/settings/skills')).toBeNull();
  });

  it('roots at /workspace/settings', () => {
    expect(SETTINGS_ROOT_PATH).toBe('/workspace/settings');
  });
});

describe('knownAppPath', () => {
  it('answers a canonical workspace path with itself', () => {
    expect(knownAppPath('/workspace/tasks')).toBe('/workspace/tasks');
    expect(knownAppPath('/workspace')).toBe('/workspace');
    expect(knownAppPath('/workspace/agents/a%2F1/files')).toBe('/workspace/agents/a%2F1/files');
  });

  it('refuses a workspace path that is not canonical', () => {
    expect(knownAppPath('/workspace/agents/a/settings')).toBeNull();
    expect(knownAppPath('/')).toBeNull();
  });

  it('answers a Settings path with its canonical spelling', () => {
    expect(knownAppPath('/workspace/settings/branding')).toBe('/workspace/settings/branding');
    expect(knownAppPath('/workspace/settings')).toBe('/workspace/settings/skills');
  });

  it.each(['https://x/y', '//x', '//workspace/settings', '/api/x', '', 'workspace/tasks', '/\\x'])(
    'refuses %j',
    (path) => {
      expect(knownAppPath(path)).toBeNull();
    },
  );
});

describe('allowedSettingsRoute', () => {
  it('passes every route through for an admin', () => {
    for (const [, route] of TABLE) expect(allowedSettingsRoute(route, true)).toEqual(route);
  });

  it('puts a non-admin on an admin-only tab on Skills', () => {
    expect(allowedSettingsRoute({ kind: 'settings', tab: 'connectors' }, false)).toEqual(SKILLS);
    expect(allowedSettingsRoute({ kind: 'settings', tab: 'slack' }, false)).toEqual(SKILLS);
  });

  it('puts a non-admin on a Workspace defaults path on Routines', () => {
    expect(allowedSettingsRoute({ kind: 'default-routine-new' }, false)).toEqual(ROUTINES);
    expect(allowedSettingsRoute({ kind: 'default-routine-edit', id: 'd1' }, false)).toEqual(ROUTINES);
    expect(allowedSettingsRoute({ kind: 'settings', tab: 'routines', category: 'defaults' }, false)).toEqual(ROUTINES);
  });

  it('leaves a non-admin’s own pages alone', () => {
    const own: SettingsRoute[] = [
      { kind: 'settings', tab: 'storage' },
      { kind: 'settings', tab: 'routines', category: 'self-improvement' },
      { kind: 'routine-new', agentId: 'a1' },
      { kind: 'routine-edit', agentId: 'a1', routineId: 'r1' },
    ];
    for (const route of own) expect(allowedSettingsRoute(route, false)).toEqual(route);
  });

  it('puts a tab this shell does not know on Skills', () => {
    expect(
      allowedSettingsRoute({ kind: 'settings', tab: 'connectors-user' } as unknown as SettingsRoute, true),
    ).toEqual(SKILLS);
  });
});

describe('S6b-3b editor routes', () => {
  it('sends a non-admin off the admin-only editor paths', () => {
    expect(allowedSettingsRoute({ kind: 'workspace-skill-new' }, false)).toEqual(SKILLS);
    expect(allowedSettingsRoute({ kind: 'workspace-skill-edit', skillId: 'w1' }, false)).toEqual(SKILLS);
    expect(allowedSettingsRoute({ kind: 'skill-promote', agentId: 'a1', skillId: 'd1' }, false)).toEqual({
      kind: 'agent-edit',
      agentId: 'a1',
    });
  });

  it('leaves a non-admin their own editors', () => {
    const own: SettingsRoute[] = [
      { kind: 'skill-new' },
      { kind: 'skill-new', agentId: 'a1' },
      { kind: 'skill-edit', skillId: 's1' },
      { kind: 'agent-new' },
      { kind: 'agent-edit', agentId: 'a1' },
    ];
    for (const route of own) expect(allowedSettingsRoute(route, false)).toEqual(route);
  });

  it('names the nav item each kind belongs to', () => {
    const cases: [SettingsRoute, string][] = [
      [{ kind: 'settings', tab: 'storage' }, 'storage'],
      [{ kind: 'routine-new', agentId: 'a1' }, 'routines'],
      [{ kind: 'routine-edit', agentId: 'a1', routineId: 'r1' }, 'routines'],
      [{ kind: 'default-routine-new' }, 'routines'],
      [{ kind: 'default-routine-edit', id: 'd1' }, 'routines'],
      [{ kind: 'skill-new' }, 'skills'],
      [{ kind: 'skill-edit', skillId: 's1' }, 'skills'],
      [{ kind: 'workspace-skill-new' }, 'skills'],
      [{ kind: 'workspace-skill-edit', skillId: 'w1' }, 'skills'],
      [{ kind: 'agent-new' }, 'agents'],
      [{ kind: 'agent-edit', agentId: 'a1' }, 'agents'],
      [{ kind: 'skill-promote', agentId: 'a1', skillId: 'd1' }, 'agents'],
    ];
    for (const [route, tab] of cases) expect(settingsRouteTab(route)).toBe(tab);
  });

  it('knows each canonical editor path as itself', () => {
    for (const [, route, canonical] of TABLE) expect(knownAppPath(canonical)).toBe(settingsRoutePath(route));
    expect(knownAppPath('/workspace/settings/agents/a1/edit')).toBe('/workspace/settings/agents/a1/edit');
  });
});

describe('S6b-3c connector routes', () => {
  const CONNECTOR_ROUTES: SettingsRoute[] = [
    { kind: 'connector-new', form: 'remote' },
    { kind: 'connector-new', form: 'general' },
    { kind: 'connector-edit', connectorId: 'c1' },
    { kind: 'connector-request', connectorId: 'c1' },
    { kind: 'connector-directory' },
    { kind: 'connector-listing' },
  ];

  it('sends a non-admin on any connector path to the default route', () => {
    for (const route of CONNECTOR_ROUTES) expect(allowedSettingsRoute(route, false)).toEqual(SKILLS);
  });

  it('leaves an admin on each connector path', () => {
    for (const route of CONNECTOR_ROUTES) expect(allowedSettingsRoute(route, true)).toEqual(route);
  });

  it('belongs every connector kind to the Connectors nav item', () => {
    for (const route of CONNECTOR_ROUTES) expect(settingsRouteTab(route)).toBe('connectors');
  });

  it('knows each canonical connector path as itself', () => {
    for (const route of CONNECTOR_ROUTES) {
      const path = settingsRoutePath(route);
      expect(knownAppPath(path)).toBe(path);
    }
  });
});
