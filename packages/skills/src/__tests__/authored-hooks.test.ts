import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  createTestHarness,
  startTestContainer,
  stopPostgresContainer,
  type TestHarness,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import type { Kysely } from 'kysely';
import type { SkillsDatabase } from '../migrations.js';
import { createSkillsPlugin } from '../plugin.js';
import type {
  SkillsAdoptAuthoredOutput,
  SkillsDeleteAuthoredOutput,
  SkillsGetOutput,
  SkillsListAuthoredOutput,
  SkillsProposeInput,
} from '../types.js';
import { blobStoreFakeServices } from './_blob-fake.js';

// Taking and removing a draft an agent wrote, on the hooks themselves. The
// pages and addresses that called them are gone.

let container: StartedPostgreSqlContainer;
let h: TestHarness;

beforeAll(async () => {
  container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
  h = await createTestHarness({
    services: {
      ...blobStoreFakeServices(),
      'http:register-route': async () => ({ unregister: () => {} }),
      'auth:require-user': async () => {
        throw new Error('not used');
      },
    },
    plugins: [
      createDatabasePostgresPlugin({ connectionString: container.getConnectionUri() }),
      createSkillsPlugin(),
    ],
  });
}, 120_000);

afterEach(async () => {
  const { db } = await h.bus.call<unknown, { db: Kysely<SkillsDatabase> }>('database:get-instance', h.ctx(), {});
  await db.deleteFrom('skills_v1_authored').execute();
  await db.deleteFrom('skills_v1_user_skills').execute();
});

afterAll(async () => {
  await h?.close({ onError: () => {} });
  if (container) await stopPostgresContainer(container);
});

const FILES = [
  { path: 'notes.md', contents: 'reference notes\n' },
  { path: 'scripts/run.py', contents: 'print("hi")\n' },
];

async function draftFor(ownerUserId: string): Promise<void> {
  const input: SkillsProposeInput = {
    ownerUserId,
    agentId: 'fern',
    manifestYaml: 'name: drafted\ndescription: A draft.\nversion: 1\nconnectors:\n  - github',
    bodyMd: 'Drafted body.\n',
    files: FILES,
    capabilityProposal: { allowedHosts: [], credentials: [], mcpServers: [], packages: { npm: [], pypi: [] } },
    origin: 'authored',
  };
  await expect(h.bus.call('skills:propose', h.ctx(), input)).resolves.toMatchObject({ status: 'active' });
}

const at = (ownerUserId: string) => ({ ownerUserId, agentId: 'fern', skillId: 'drafted' });
const adopt = (who: string) =>
  h.bus.call<unknown, SkillsAdoptAuthoredOutput>('skills:adopt-authored', h.ctx(), at(who));
const remove = (who: string) =>
  h.bus.call<unknown, SkillsDeleteAuthoredOutput>('skills:delete-authored', h.ctx(), at(who));
const drafts = async (ownerUserId: string) =>
  (
    await h.bus.call<unknown, SkillsListAuthoredOutput>('skills:list-authored', h.ctx(), {
      ownerUserId,
      agentId: 'fern',
    })
  ).skills.map((s) => s.skillId);
const mine = (ownerUserId: string) =>
  h.bus.call<unknown, SkillsGetOutput>('skills:get', h.ctx(), {
    skillId: 'drafted',
    scope: 'user',
    ownerUserId,
  });

describe('skills:adopt-authored', () => {
  it('copies the text and every file into the person’s own skill, and the draft is taken', async () => {
    await draftFor('alice');
    expect(await adopt('alice')).toEqual({ skillId: 'drafted', created: true, adopted: true });
    const copy = await mine('alice');
    expect(copy.bodyMd).toBe('Drafted body.\n');
    expect(copy.connectors).toEqual(['github']);
    expect([...copy.files].sort((a, b) => a.path.localeCompare(b.path))).toEqual(FILES);
    expect(await drafts('alice')).toEqual([]);
  });

  it('refuses a draft that was already taken', async () => {
    await draftFor('alice');
    await adopt('alice');
    await expect(adopt('alice')).rejects.toMatchObject({ code: 'not-adoptable' });
  });

  it('refuses one that is nobody’s, or somebody else’s', async () => {
    await expect(adopt('alice')).rejects.toMatchObject({ code: 'not-authored' });
    await draftFor('bob');
    await expect(adopt('alice')).rejects.toMatchObject({ code: 'not-authored' });
    expect(await drafts('bob')).toEqual(['drafted']);
  });
});

describe('skills:delete-authored', () => {
  it('removes the draft, saves no copy, and says no the second time', async () => {
    await draftFor('alice');
    expect(await remove('alice')).toEqual({ deleted: true });
    expect(await drafts('alice')).toEqual([]);
    await expect(mine('alice')).rejects.toMatchObject({ code: 'skill-not-found' });
    expect(await remove('alice')).toEqual({ deleted: false });
  });

  it('leaves somebody else’s alone', async () => {
    await draftFor('bob');
    expect(await remove('alice')).toEqual({ deleted: false });
    expect(await drafts('bob')).toEqual(['drafted']);
  });
});
