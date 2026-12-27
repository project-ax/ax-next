import { describe, expect, it } from 'vitest';
import {
  createIpcClient,
  HostUnavailableError,
  SkillListRequestSchema,
  SkillListResponseSchema,
  SkillOpenRequestSchema,
  SkillOpenResponseSchema,
} from '../index.js';

const listed = { id: 'meeting-notes', title: 'Meeting notes', description: 'Writes them up.', connectors: ['mail'], revision: 'r1' };

describe('skill.list and skill.open schemas', () => {
  it('skill.list takes only an empty body', () => {
    expect(SkillListRequestSchema.safeParse({}).success).toBe(true);
    for (const body of [{ userId: 'u1' }, { outsider: false }, { sessionId: 's1' }]) {
      expect(SkillListRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it('skill.open takes one skill id and nothing else', () => {
    expect(SkillOpenRequestSchema.safeParse({ id: 'meeting-notes' }).success).toBe(true);
    for (const body of [
      {},
      { id: 'meeting-notes', userId: 'u1' },
      { id: 'meeting-notes', outsider: false },
      { id: '../meeting-notes' },
      { id: 'Meeting' },
      { id: `a${'b'.repeat(64)}` },
    ]) {
      expect(SkillOpenRequestSchema.safeParse(body).success).toBe(false);
    }
  });

  it('a list answer keeps only what a runner may know about a skill', () => {
    const hostSide = { ...listed, from: 'company', authorUserId: 'usr_dana' };
    expect(SkillListResponseSchema.parse({ skills: [hostSide] })).toEqual({ skills: [listed] });
    // Not saying which connectors costs the skill nothing else.
    const { connectors: _, ...without } = listed;
    expect(SkillListResponseSchema.parse({ skills: [without] })).toEqual({ skills: [{ ...listed, connectors: [] }] });
  });

  it('an open answer is an id and text files', () => {
    const answer = { id: 'meeting-notes', files: [{ path: 'SKILL.md', contents: '# x' }] };
    expect(SkillOpenResponseSchema.parse(answer)).toEqual(answer);
    expect(SkillOpenResponseSchema.safeParse({ id: 'meeting-notes' }).success).toBe(false);
  });
});

describe('skill.list and skill.open on the real client', () => {
  it.each([
    ['skill.list', {}, { skills: [listed] }],
    ['skill.open', { id: 'meeting-notes' }, { id: 'meeting-notes', files: [{ path: 'SKILL.md', contents: '# x' }] }],
  ] as const)('%s parses its answer', async (action, payload, answer) => {
    const seen: string[] = [];
    const client = createIpcClient({
      runnerEndpoint: 'unix:///tmp/unused.sock',
      token: 'tok-abc',
      maxRetries: 0,
      __requestOnce: async ({ pathWithQuery }) => {
        seen.push(pathWithQuery);
        return { status: 200, body: Buffer.from(JSON.stringify(answer)) };
      },
    });
    await expect(client.call(action, payload)).resolves.toEqual(answer);
    expect(seen).toEqual([`/${action}`]);
  });

  // They run while a person waits for a chat to start, so neither may spend the
  // two minutes other reads get to ride out a host restart.
  it.each(['skill.list', 'skill.open'] as const)('%s gives up on a missing host within seconds', async (action) => {
    let clock = 0;
    const client = createIpcClient({
      runnerEndpoint: 'unix:///tmp/unused.sock',
      token: 'tok-abc',
      now: () => clock,
      retryBackoff: (a) => {
        clock += 100 * 2 ** a;
        return 0;
      },
      __requestOnce: async () => {
        throw new HostUnavailableError('connect failed: ECONNREFUSED');
      },
    });
    await expect(client.call(action, {})).rejects.toBeInstanceOf(HostUnavailableError);
    expect(clock).toBeLessThan(10_000);
  });
});
