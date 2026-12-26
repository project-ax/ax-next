import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createLogger,
  HookBus,
  makeAgentContext,
  PluginError,
  type AgentContext,
  type AgentContextSource,
} from '@ax/core';
import { createIpcClient, IpcRequestError, type IpcClient } from '@ax/ipc-protocol';
import { createTestHarness, type TestHarness } from '@ax/test-harness';
import {
  createSessionInmemoryPlugin,
  type SessionCreateInput,
  type SessionCreateOutput,
} from '@ax/session-inmemory';
import { createListener, type Listener } from '@ax/ipc-server';
import { skillListHandler } from '../handlers/skill-list.js';
import { skillOpenHandler } from '../handlers/skill-open.js';

// POST /skill.list and /skill.open over a real socket, a real session record
// and the runner's real client. The skills service is a stand-in that keeps
// @ax/skills' promises (`skills:for-turn` / `skills:open`): u-1 has one private
// skill, the company has one, and an outsider only gets the company's.

const OWN = 'salary-review';
const COMPANY = 'meeting-notes';

interface Viewer {
  userId: string;
  outsider: boolean;
}

function skillsService(): {
  asked: Array<Viewer & { id?: string }>;
  services: Record<string, (ctx: AgentContext, input: unknown) => Promise<unknown>>;
} {
  const asked: Array<Viewer & { id?: string }> = [];
  const idsFor = ({ userId, outsider }: Viewer): string[] =>
    !outsider && userId === 'u-1' ? [OWN, COMPANY] : [COMPANY];
  return {
    asked,
    services: {
      'skills:for-turn': async (_ctx, input) => {
        asked.push(input as Viewer);
        return {
          skills: idsFor(input as Viewer).map((id) => ({
            id,
            title: `Title of ${id}`,
            description: `Does ${id}.`,
            from: id === OWN ? 'person' : 'company',
            ...(id === COMPANY ? { authorUserId: 'usr_dana' } : {}),
            connectors: ['mail'],
            revision: `rev-${id}`,
          })),
        };
      },
      'skills:open': async (_ctx, input) => {
        const { id, ...viewer } = input as Viewer & { id: string };
        asked.push({ ...viewer, id });
        if (!idsFor(viewer).includes(id)) {
          throw new PluginError({ code: 'not-found', plugin: '@ax/skills', message: `no ${id} here` });
        }
        return { id, files: [{ path: 'SKILL.md', contents: `Text of ${id}` }] };
      },
    },
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean();
});

/** A runner's client for a session that belongs to `userId`, or to nobody. */
async function runnerFor(
  owner: { userId: string; source?: AgentContextSource } | null,
  services: Parameters<typeof createTestHarness>[0]['services'],
): Promise<IpcClient> {
  const harness: TestHarness = await createTestHarness({
    plugins: [createSessionInmemoryPlugin()],
    ...(services !== undefined ? { services } : {}),
  });
  const { token } = await harness.bus.call<SessionCreateInput, SessionCreateOutput>(
    'session:create',
    harness.ctx(),
    {
      sessionId: 's-skills',
      workspaceRoot: '/tmp/ws',
      ...(owner !== null
        ? {
            owner: {
              agentId: 'a-1',
              agentConfig: {
                displayName: 'Juniper',
                systemPromptAugment: '',
                allowedTools: [],
                mcpConfigIds: [],
                model: 'anthropic/claude-sonnet-4-7',
                runner: 'claude-sdk',
              },
              ...owner,
            },
          }
        : {}),
    },
  );
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ax-ipc-skills-'));
  const socketPath = path.join(dir, 'ipc.sock');
  const listener: Listener = await createListener({ socketPath, sessionId: 's-skills', bus: harness.bus });
  cleanups.push(async () => {
    await listener.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });
  return createIpcClient({ runnerEndpoint: `unix://${socketPath}`, token, maxRetries: 0 });
}

async function refusal(call: Promise<unknown>): Promise<IpcRequestError> {
  const err = await call.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(IpcRequestError);
  return err as IpcRequestError;
}

describe('skill.list and skill.open', () => {
  it("gives a runner its own person's skills and the company's, and only what it needs to know", async () => {
    const skills = skillsService();
    const client = await runnerFor({ userId: 'u-1' }, skills.services);

    expect(await client.call('skill.list', {})).toEqual({
      skills: [
        { id: OWN, title: `Title of ${OWN}`, description: `Does ${OWN}.`, connectors: ['mail'], revision: `rev-${OWN}` },
        { id: COMPANY, title: `Title of ${COMPANY}`, description: `Does ${COMPANY}.`, connectors: ['mail'], revision: `rev-${COMPANY}` },
      ],
    });
    expect(await client.call('skill.open', { id: OWN })).toEqual({
      id: OWN,
      files: [{ path: 'SKILL.md', contents: `Text of ${OWN}` }],
    });
    expect(skills.asked).toEqual([
      { userId: 'u-1', outsider: false },
      { userId: 'u-1', outsider: false, id: OWN },
    ]);
  });

  it("an outsider's session neither lists nor opens a private skill", async () => {
    const skills = skillsService();
    const client = await runnerFor({ userId: 'u-1', source: 'external' }, skills.services);

    const { skills: listed } = (await client.call('skill.list', {})) as { skills: Array<{ id: string }> };
    expect(listed.map((s) => s.id)).toEqual([COMPANY]);

    const err = await refusal(client.call('skill.open', { id: OWN }));
    expect([err.status, err.code, err.message]).toEqual([404, 'NOT_FOUND', 'not found']);
    await expect(client.call('skill.open', { id: COMPANY })).resolves.toMatchObject({ id: COMPANY });
    expect(skills.asked.every((a) => a.outsider)).toBe(true);
  });

  it('a runner cannot say who it is asking for', async () => {
    const skills = skillsService();
    const client = await runnerFor({ userId: 'u-1', source: 'external' }, skills.services);

    for (const claim of [{ userId: 'u-1' }, { outsider: false }]) {
      expect((await refusal(client.call('skill.list', claim))).status).toBe(400);
      expect((await refusal(client.call('skill.open', { id: OWN, ...claim }))).status).toBe(400);
    }
    expect(skills.asked).toEqual([]);
  });

  it("answers 404 for an id that isn't on the list, without repeating it", async () => {
    const client = await runnerFor({ userId: 'u-1' }, skillsService().services);

    const err = await refusal(client.call('skill.open', { id: 'no-such-skill' }));
    expect([err.status, err.code, err.message]).toEqual([404, 'NOT_FOUND', 'not found']);
  });

  it('a session with no owner has no skills', async () => {
    const skills = skillsService();
    const client = await runnerFor(null, skills.services);

    expect(await client.call('skill.list', {})).toEqual({ skills: [] });
    expect((await refusal(client.call('skill.open', { id: COMPANY }))).status).toBe(404);
    expect(skills.asked).toEqual([]);
  });

  it('a deployment without a skills plugin has no skills', async () => {
    const client = await runnerFor({ userId: 'u-1' }, {});

    expect(await client.call('skill.list', {})).toEqual({ skills: [] });
    expect((await refusal(client.call('skill.open', { id: COMPANY }))).status).toBe(404);
  });
});

// The client drops fields it doesn't know, so only the handler's own answer
// shows what the host puts on the wire.
it('skill.list never sends whose skill it is, or who shares it', async () => {
  const bus = new HookBus();
  bus.registerService('skills:for-turn', '@ax/skills', skillsService().services['skills:for-turn']!);
  const ctx = makeAgentContext({ sessionId: 's1', agentId: 'a1', userId: 'u-1' });
  const { body } = (await skillListHandler({}, ctx, bus)) as { body: { skills: object[] } };
  expect(body.skills.map((s) => Object.keys(s).sort())).toEqual([
    ['connectors', 'description', 'id', 'revision', 'title'],
    ['connectors', 'description', 'id', 'revision', 'title'],
  ]);
});

describe('what skill.list and skill.open log', () => {
  function logged(): { ctx: AgentContext; entries: Array<Record<string, unknown>> } {
    const entries: Array<Record<string, unknown>> = [];
    const logger = createLogger({
      reqId: 'req-skills',
      writer: (line) => entries.push(JSON.parse(line) as Record<string, unknown>),
    });
    return {
      ctx: makeAgentContext({ reqId: 'req-skills', sessionId: 's1', agentId: 'a1', userId: 'u1', logger }),
      entries,
    };
  }
  function failing(hook: string, err: Error): HookBus {
    const bus = new HookBus();
    bus.registerService(hook, '@ax/skills', async () => {
      throw err;
    });
    return bus;
  }

  it.each([
    ['skill.list', 'skills:for-turn', skillListHandler, {}],
    ['skill.open', 'skills:open', skillOpenHandler, { id: 'meeting-notes' }],
  ] as const)('%s: a host fault is a plain 500, logged with codes and no message', async (action, hook, handler, body) => {
    const { ctx, entries } = logged();
    const r = await handler(body, ctx, failing(hook, new Error('SECRET-SKILL-TEXT')));
    expect(r).toEqual({
      status: 500,
      body: { error: { code: 'INTERNAL', message: 'internal server error' } },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'error',
      msg: 'ipc_dispatch_internal_error',
      action,
      code: 'unknown',
      hookName: hook,
    });
    expect(JSON.stringify(entries)).not.toContain('SECRET-SKILL-TEXT');
  });

  it('skill.open: a skill that has gone is a warning with its id', async () => {
    const { ctx, entries } = logged();
    const gone = new PluginError({ code: 'not-found', plugin: '@ax/skills', message: 'SECRET-SKILL-TEXT' });
    await skillOpenHandler({ id: 'meeting-notes' }, ctx, failing('skills:open', gone));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'warn',
      action: 'skill.open',
      skillId: 'meeting-notes',
      code: 'not-found',
    });
    expect(JSON.stringify(entries)).not.toContain('SECRET-SKILL-TEXT');
  });
});
