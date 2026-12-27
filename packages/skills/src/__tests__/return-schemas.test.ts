import { describe, it, expect } from 'vitest';
import {
  SkillsDeleteOutputSchema,
  SkillsGetOutputSchema,
  SkillsListOutputSchema,
  SkillsUpsertOutputSchema,
  SkillsApprovedCapsListOutputSchema,
  SkillsApprovedCapsRevokeOutputSchema,
  SkillsProposeOutputSchema,
  type SkillsProposeOutput,
  type SkillDetail,
  type SkillSummary,
  type SkillsDeleteOutput,
  type SkillsListOutput,
  type SkillsUpsertOutput,
  type SkillsApprovedCapsListOutput,
  type SkillsApprovedCapsRevokeOutput,
} from '../types.js';

// ARCH-13 drift guard for the `skills:*` returns schemas. A fully-populated
// interface-typed value must round-trip through `.parse` without losing a
// field (a stripped field diverges under `toEqual`; a new required interface
// field fails to compile here).

// TASK-100 — a skill carries no capability block; its only declared reach is the
// connectors it references.

const summary: SkillSummary = {
  id: 'github',
  title: 'GitHub',
  description: 'GitHub helper',
  version: 3,
  connectors: ['github-connector', 'gitlab_ce'],
  sourceUrl: 'https://example.com/github.md',
  updatedAt: '2026-01-01T00:00:00.000Z',
  authorUserId: 'u2',
};

const detail: SkillDetail = {
  ...summary,
  bodyMd: '# GitHub',
  manifestYaml: 'id: github',
  files: [{ path: 'scripts/run.py', contents: 'print(1)' }],
};

describe('skills return schemas', () => {
  it('skills:list round-trips a fully-populated SkillsListOutput', () => {
    const full: SkillsListOutput = { skills: [summary] };
    expect(SkillsListOutputSchema.parse(full)).toEqual(full);
  });

  it('skills:get round-trips a fully-populated SkillDetail', () => {
    const full: SkillDetail = { ...detail, revision: 'v1', authorHasOwn: true };
    expect(SkillsGetOutputSchema.parse(full)).toEqual(full);
  });

  // TASK-100 — the skill capability block (and its credential `account` tag) was
  // removed from the skill hook surface; the credential account tag now lives on
  // the connector, validated by @ax/connectors' own schemas. So the old
  // "SkillsGetOutputSchema preserves the credential account tag" test is gone.

  // TASK-92 — the connectors[] soft-dependency reference list must survive the
  // return-validation strip (the hook-bus strips keys absent from the schema).
  // A schema that forgot the field would silently drop it.
  it('SkillsGetOutputSchema preserves the connectors reference list', () => {
    const parsed = SkillsGetOutputSchema.parse(detail) as SkillDetail;
    expect(parsed.connectors).toEqual(['github-connector', 'gitlab_ce']);
  });

  it('skills:upsert round-trips a fully-populated SkillsUpsertOutput', () => {
    const full: SkillsUpsertOutput = { skillId: 'github', created: true };
    expect(SkillsUpsertOutputSchema.parse(full)).toEqual(full);
  });

  it('skills:delete round-trips the empty output', () => {
    const full: SkillsDeleteOutput = {};
    expect(SkillsDeleteOutputSchema.parse(full)).toEqual(full);
  });

  it('skills:delete rejects a non-empty object (strict)', () => {
    expect(SkillsDeleteOutputSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('strips a stray capabilities field from a skill summary (no longer in the schema)', () => {
    // TASK-100 — the schema has no `capabilities` key, so the hook-bus strips it.
    const withStray = { ...summary, capabilities: { allowedHosts: ['x'] } };
    const parsed = SkillsListOutputSchema.parse({ skills: [withStray] }) as SkillsListOutput;
    expect('capabilities' in parsed.skills[0]!).toBe(false);
    expect(parsed.skills[0]!.connectors).toEqual(['github-connector', 'gitlab_ce']);
  });

  it('SkillsApprovedCapsListOutputSchema round-trips a fully-populated value', () => {
    const v: SkillsApprovedCapsListOutput = {
      capabilities: [
        { kind: 'host', value: 'api.github.com' },
        { kind: 'slot', value: 'GITHUB_TOKEN' },
        { kind: 'npm', value: '@scope/pkg' },
        { kind: 'pypi', value: 'requests' },
        { kind: 'mcp', value: 'gh-mcp' },
      ],
    };
    expect(SkillsApprovedCapsListOutputSchema.parse(v)).toEqual(v);
  });

  it('SkillsApprovedCapsListOutputSchema round-trips an empty capabilities list', () => {
    const v: SkillsApprovedCapsListOutput = { capabilities: [] };
    expect(SkillsApprovedCapsListOutputSchema.parse(v)).toEqual(v);
  });

  it('SkillsApprovedCapsListOutputSchema rejects an unknown cap kind', () => {
    expect(
      SkillsApprovedCapsListOutputSchema.safeParse({
        capabilities: [{ kind: 'unknown', value: 'x' }],
      }).success,
    ).toBe(false);
  });

  it('skills:approved-caps-revoke output round-trips', () => {
    const v: SkillsApprovedCapsRevokeOutput = { cleared: false };
    expect(SkillsApprovedCapsRevokeOutputSchema.parse(v)).toEqual(v);
  });

  it.each<SkillsProposeOutput>([{ status: 'offered', offerId: 'o1', next: 'Carry on.' }, { status: 'refused', reason: 'Give it a title.' }])(
    'skills:propose output round-trips (%o)',
    (v) => expect(SkillsProposeOutputSchema.parse(v)).toEqual(v),
  );
});
