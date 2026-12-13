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
  type SettingsRoute,
} from '../settings-route';

const ROUTINES: SettingsRoute = { kind: 'settings', tab: 'routines' };
const SKILLS: SettingsRoute = { kind: 'settings', tab: 'skills' };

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
