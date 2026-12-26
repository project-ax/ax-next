import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HookBus, PluginError, makeAgentContext, type AgentContext, type Logger } from '@ax/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Answer } from '../answers.js';
import type { PromptAction } from '../blocks.js';
import { COPY } from '../copy.js';
import { cleanPromptSubject } from '../format.js';
import { PROMPT_MAX, PROMPT_SUBJECT_MAX, PROMPT_TTL_MS } from '../limits.js';
import {
  HOST_RE,
  connectorPromptFor,
  createConnectorAnswer,
  createHostAnswer,
  hostSubject,
} from '../permission-prompts.js';
import { createPromptRegistry, type Prompt, type PromptContext, type PromptSubject } from '../prompts.js';
import type { InstallRow } from '../store.js';
import { fakeBotToken } from './fake-slack-tokens.js';

/*
  A host the sandbox was refused (the egress wall's card), asked about in
  Slack (permission-prompts.ts). The host is whatever the sandbox tried to
  reach: untrusted. It is shown, and acted on, only once it passes the egress
  proxy's own HOST_RE. Allow widens the turn's live session, as the prompt's
  own user (`proxy:add-host`, which re-checks that the user owns the
  session), and then keeps the host on the agent's allowed sites for that
  user (`host-grants:grant`, TASK-1208), even once the session has ended.
  Nothing is kept unless the live add answered first. Deny calls nothing.
  Every answer is a COPY line, and settles.

  And a connector the agent asked to use (request_connector's card). Allow
  and Deny only when adding it takes nothing else; a sign-in or a key goes to
  the web app. Allow, as the prompt's own user, reads the conversation back
  (`conversations:get`, which owns it to that user and re-checks the agent)
  and checks it is the prompt's agent's, reads the connector back, and adds
  it, as someone who must still be able to change that agent's connectors.
*/

// ── Fixtures ────────────────────────────────────────────────────────────────

const BOT_TOKEN = fakeBotToken('PERMISSIONPROMPTSTESTSECRET');
const INSTALL_ID = 'q3VtZ0xH4kTn9Wb2LmPa1A';
const INSTALL: InstallRow = {
  installId: INSTALL_ID,
  status: 'active',
  appId: 'A07QF9ZK2MN',
  clientId: '7512345678901.7598765432109',
  botName: 'canopy-works',
  teamId: 'T07ABCDEF12',
  teamName: 'Canopy Works',
  botUserId: 'U07BOTUSER1',
  connectedByUserId: 'usr_admin',
  createdAt: new Date('2026-11-13T10:00:00Z'),
  configTokenAddedAt: new Date('2026-11-13T10:00:00Z'),
  installedAt: new Date('2026-11-13T10:05:00Z'),
};
const PROMPT_TS = '1763121660.000200';

/** Mel's DM turn, whose sandbox was refused a host. */
const MEL_DM: PromptContext = {
  installId: INSTALL_ID,
  teamId: 'T07ABCDEF12',
  channel: 'D07DMMEL001',
  threadTs: '1763121600.000100',
  askerSlackId: 'U07MEL00001',
  userId: 'usr_mel',
  agentId: 'agt_mel',
  conversationId: 'conv_mel_dm',
  mode: 'dm',
};

/** The turn's live sandbox session, as the egress proxy named it on the card. */
const SESSION = 'sess_live_0001';
const HOST = 'api.example.com';
const HOST_PROMPT: PromptSubject = { kind: 'host', host: HOST, sessionId: SESSION };
/** What an Allow on Mel's prompt keeps: the host, on her agent's allowed sites, added by her (@ax/host-grants' key). */
const MEL_KEY = { ownerUserId: 'usr_mel', agentId: 'agt_mel', host: HOST };

/** The longest name HOST_RE takes: 253 characters, in labels of at most 63. */
const LONGEST = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;

/**
 * Hosts the egress proxy would never let through, so never shown: an
 * attempted broadcast, a space, uppercase (the proxy compares exactly), one
 * character past DNS's 253, a port, a trailing dot, a scheme, a path, a
 * wildcard, a label too long or badly edged, an empty one, an underscore.
 */
const REFUSED = [
  '',
  '<!channel>',
  '@here',
  'a b',
  'EXAMPLE.com',
  'Api.example.com',
  `${LONGEST}d`,
  'api.example.com:443',
  'api.example.com.',
  '.example.com',
  'https://api.example.com',
  'api.example.com/path',
  '*.example.com',
  `${'a'.repeat(64)}.com`,
  '-a.example.com',
  'a-.example.com',
  'a..example.com',
  'exa_mple.com',
];

/**
 * credential-proxy's own HOST_RE, as its source spells it: read from the
 * file, never imported (invariant 2). The twin this package keeps must match
 * it exactly, or a host shown here could be one the proxy refuses (or the
 * reverse).
 */
function proxyHostPattern(): string {
  const file = fileURLToPath(new URL('../../../credential-proxy/src/plugin.ts', import.meta.url));
  const found = /const HOST_RE =\s*\/(.+)\/;/.exec(readFileSync(file, 'utf8'));
  if (found === null) throw new Error('credential-proxy/src/plugin.ts no longer spells HOST_RE the way this test reads it');
  return found[1]!;
}

interface Line {
  level: string;
  msg: string;
  fields: Record<string, unknown>;
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface ProxyOptions {
  /** Who owns the live session, by the proxy's own record. Default: Mel. */
  owner?: string;
  /** The session has ended: the proxy no longer knows it. */
  ended?: boolean;
  /** Instead of the proxy's rules: this answer, or this throw. */
  answer?: () => unknown;
  /** The bus's deadline for the call, as a registration would set it. */
  timeoutMs?: number;
  /** The call answers only once this settles. */
  until?: Promise<void>;
}

interface GrantOptions {
  /** Instead of @ax/host-grants' rules: this answer, or this throw. */
  answer?: () => unknown;
  /** The bus's deadline for the call, as a registration would set it. */
  timeoutMs?: number;
  /** The call answers only once this settles. */
  until?: Promise<void>;
}

/**
 * A host answer on a bus whose `proxy:add-host` answers as credential-proxy's
 * does, and whose `host-grants:grant` keeps a host as @ax/host-grants does
 * (once per person, agent and host: `created: false` for one already kept),
 * unless told otherwise. `order` is both hooks' calls, as they came.
 */
function world(proxy: ProxyOptions | 'absent' = {}, grants: GrantOptions | 'absent' = {}) {
  const lines: Line[] = [];
  const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => {
    lines.push({ level, msg, fields: { ...fields } });
  };
  const logger: Logger = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: () => logger };

  const bus = new HookBus({ stallWarnMs: Number.POSITIVE_INFINITY });
  const calls: Array<{ ctx: AgentContext; input: unknown }> = [];
  /** Each `host-grants:grant` call: what an Allow asked to keep on the agent's allowed sites. */
  const remembered: Array<{ ctx: AgentContext; input: unknown }> = [];
  const order: string[] = [];
  /** The live session's allowlist: what the proxy now lets the sandbox reach. */
  const allowlist = new Set<string>();
  if (proxy !== 'absent') {
    const pattern = new RegExp(proxyHostPattern());
    bus.registerService(
      'proxy:add-host',
      'fake-credential-proxy',
      async (ctx, input) => {
        order.push('add-host');
        calls.push({ ctx, input: JSON.parse(JSON.stringify(input)) as unknown });
        if (proxy.until !== undefined) await proxy.until;
        if (proxy.answer !== undefined) return proxy.answer();
        // In credential-proxy's order (plugin.ts `proxy:add-host`): the host, then the session, then its owner.
        const { sessionId, host } = input as { sessionId: string; host: string };
        if (typeof host !== 'string' || !pattern.test(host)) {
          throw new PluginError({ code: 'invalid-host', plugin: 'fake-credential-proxy', message: `invalid host: ${host}` });
        }
        if (proxy.ended === true || sessionId !== SESSION) return { added: false };
        if (ctx.userId !== (proxy.owner ?? 'usr_mel')) {
          throw new PluginError({ code: 'forbidden', plugin: 'fake-credential-proxy', message: 'caller is not the session owner' });
        }
        allowlist.add(host);
        return { added: true, agentId: 'agt_mel' };
      },
      proxy.timeoutMs !== undefined ? { timeoutMs: proxy.timeoutMs } : {},
    );
  }
  if (grants !== 'absent') {
    /** The allowed sites @ax/host-grants keeps, one row per person, agent and host. */
    const kept = new Set<string>();
    bus.registerService(
      'host-grants:grant',
      'fake-host-grants',
      async (ctx, input) => {
        order.push('remember');
        remembered.push({ ctx, input: JSON.parse(JSON.stringify(input)) as unknown });
        if (grants.until !== undefined) await grants.until;
        if (grants.answer !== undefined) return grants.answer();
        const { ownerUserId, agentId, host } = input as { ownerUserId: string; agentId: string; host: string };
        const key = `${ownerUserId}|${agentId}|${host}`;
        const had = kept.has(key);
        kept.add(key);
        return { created: !had };
      },
      grants.timeoutMs !== undefined ? { timeoutMs: grants.timeoutMs } : {},
    );
  }

  let minted = 0;
  const prompts = createPromptRegistry({
    now: () => Date.parse('2026-11-14T12:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, ++minted),
    ttlMs: PROMPT_TTL_MS,
    max: PROMPT_MAX,
  });
  const answer = createHostAnswer({ bus });

  return {
    calls,
    remembered,
    order,
    allowlist,
    lines,
    /** A prompt as the turn opens one: a host card's subject and its ask. */
    open(subject: PromptSubject = HOST_PROMPT, c: PromptContext = MEL_DM): Prompt {
      const text = subject.kind === 'host' ? COPY.hostSubject(subject.host) : 'Wants to gain access to a new service or key';
      const prompt = prompts.add(c, subject, text);
      prompts.posted(prompt.id, PROMPT_TS);
      return prompt;
    },
    /** The asker's click, once the gate has proved it is theirs: run as the prompt's user, agent and conversation (answers.ts step 9). */
    click(prompt: Prompt, action: PromptAction = 'allow'): Promise<Answer> {
      const ctx = makeAgentContext({
        sessionId: 'channel-slack',
        agentId: prompt.agentId,
        userId: prompt.userId,
        conversationId: prompt.conversationId,
        logger,
      });
      return answer(ctx, prompt, action, { install: INSTALL, botToken: BOT_TOKEN, messageTs: PROMPT_TS });
    },
    logged(msg: string): Array<Record<string, unknown>> {
      return lines.filter((l) => l.msg === msg).map((l) => l.fields);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

// ── The tests ───────────────────────────────────────────────────────────────

describe("HOST_RE: the egress proxy's own host pattern", () => {
  it("is credential-proxy's, character for character (read from its source, not imported)", () => {
    expect(HOST_RE.source).toBe(proxyHostPattern());
    expect(HOST_RE.flags).toBe('');
  });

  it('takes a lowercase DNS name of up to 253 characters, and nothing else', () => {
    for (const host of ['api.example.com', 'a', 'xn--bcher-kva.example', `${'a'.repeat(63)}.com`, LONGEST]) {
      expect(HOST_RE.test(host), host).toBe(true);
    }
    expect(LONGEST).toHaveLength(253);
    for (const host of REFUSED) expect(HOST_RE.test(host), host).toBe(false);
  });
});

describe('hostSubject: what a host prompt asks', () => {
  it('a host the proxy would take: the ask, naming it exactly as the sandbox asked for it, and saying before the click that an Allow lasts (TASK-1208)', () => {
    expect(hostSubject(HOST)).toBe(COPY.hostSubject(HOST));
    expect(hostSubject(HOST)).toBe('Wants to connect to api.example.com. Once allowed, it stays allowed.');
    expect(hostSubject(LONGEST)).toBe(COPY.hostSubject(LONGEST));
    // The longest host still fits, and the draw keeps every word: the "stays allowed" is never cut off.
    expect(COPY.hostSubject(LONGEST).length).toBeLessThanOrEqual(PROMPT_SUBJECT_MAX);
    expect(cleanPromptSubject(COPY.hostSubject(LONGEST))).toBe(COPY.hostSubject(LONGEST));
  });

  it('anything else is null: never shown, never asked about', () => {
    for (const host of REFUSED) expect(hostSubject(host), host).toBeNull();
    for (const notText of [undefined, null, 42, [HOST], { toString: () => HOST }]) {
      expect(hostSubject(notText as unknown as string), String(notText)).toBeNull();
    }
  });
});

describe('createHostAnswer: Allow and Deny on a host prompt', () => {
  it("Allow: proxy:add-host once, as the prompt's user, for exactly the session and host the card named; then the host is kept on the agent's allowed sites for that user (TASK-1208)", async () => {
    const w = world();
    const prompt = w.open();

    expect(await w.click(prompt)).toEqual({ line: COPY.hostAllowed, settle: true });

    expect(w.calls).toHaveLength(1);
    expect(w.calls[0]!.input).toEqual({ sessionId: SESSION, host: HOST });
    const ctx = w.calls[0]!.ctx;
    expect({ userId: ctx.userId, agentId: ctx.agentId, conversationId: ctx.conversationId }).toEqual({
      userId: 'usr_mel',
      agentId: 'agt_mel',
      conversationId: 'conv_mel_dm',
    });
    // The live session first, then kept: for the prompt's own user and agent, exactly the host the card named.
    expect(w.order).toEqual(['add-host', 'remember']);
    expect(w.remembered.map((r) => r.input)).toEqual([MEL_KEY]);
    const keptAs = w.remembered[0]!.ctx;
    expect({ userId: keptAs.userId, agentId: keptAs.agentId }).toEqual({ userId: 'usr_mel', agentId: 'agt_mel' });
    expect(w.allowlist).toEqual(new Set([HOST]));
    expect(w.lines).toEqual([]);
  });

  it('Allow once the session has ended (a prompt lives a day, a session idles out in minutes): the proxy changes nothing, but the host is still kept, from now on', async () => {
    const w = world({ ended: true });
    expect(await w.click(w.open())).toEqual({ line: COPY.hostAllowed, settle: true });
    expect(w.calls).toHaveLength(1);
    expect(w.allowlist.size).toBe(0);
    expect(w.remembered.map((r) => r.input)).toEqual([MEL_KEY]);
    expect(w.lines).toEqual([]);
  });

  it('a host already kept (`created: false`): kept all the same, from now on', async () => {
    const w = world({}, { answer: () => ({ created: false }) });
    expect(await w.click(w.open())).toEqual({ line: COPY.hostAllowed, settle: true });
    expect(w.remembered.map((r) => r.input)).toEqual([MEL_KEY]);
    expect(w.lines).toEqual([]);
  });

  it("kept on the channel's agent, added by the asker: the prompt's own user and agent, never the agent the proxy names", async () => {
    const w = world({ answer: () => ({ added: true, agentId: 'agt_other' }) });
    expect(await w.click(w.open())).toEqual({ line: COPY.hostAllowed, settle: true });
    expect(w.remembered.map((r) => r.input)).toEqual([MEL_KEY]);
    expect((w.remembered[0]!.input as { agentId: string }).agentId).toBe('agt_mel');

    // Mel's turn in #support, a team agent's channel: kept for Mel on that agent, nobody else.
    const team = world({ answer: () => ({ added: true, agentId: 'agt_other' }) });
    const melInSupport: PromptContext = {
      ...MEL_DM,
      channel: 'C07SUPPORT01',
      agentId: 'agt_support',
      conversationId: 'conv_mel_support',
      mode: 'attended',
    };
    expect(await team.click(team.open(HOST_PROMPT, melInSupport))).toEqual({ line: COPY.hostAllowed, settle: true });
    expect(team.remembered.map((r) => r.input)).toEqual([{ ownerUserId: 'usr_mel', agentId: 'agt_support', host: HOST }]);
  });

  it('no host-grants:grant on the bus: let through for the live session only, and the line says for now (or nothing changed, once the session has ended)', async () => {
    const live = world({}, 'absent');
    expect(await live.click(live.open())).toEqual({ line: COPY.hostAllowedForNow, settle: true });
    expect(live.allowlist).toEqual(new Set([HOST]));
    expect(live.lines).toEqual([]);

    const ended = world({ ended: true }, 'absent');
    expect(await ended.click(ended.open())).toEqual({ line: COPY.hostEnded, settle: true });
    expect(ended.lines).toEqual([]);
  });

  it.each(['invalid-host', 'missing-field', 'invalid-return'])(
    "the allowed sites refuse it, or its answer fails its shape (%s): never 'from now on'; for now while the session lives, nothing changed once it has ended; logged by code",
    async (code) => {
      const refuse = (): never => {
        throw new PluginError({ code, plugin: 'fake-host-grants', message: 'x' });
      };
      const live = world({}, { answer: refuse });
      expect(await live.click(live.open())).toEqual({ line: COPY.hostAllowedForNow, settle: true });
      expect(live.allowlist).toEqual(new Set([HOST]));
      expect(live.logged('slack_prompt_failed')).toEqual([{ installId: INSTALL_ID, kind: 'host', stage: 'remember', code }]);

      const ended = world({ ended: true }, { answer: refuse });
      expect(await ended.click(ended.open())).toEqual({ line: COPY.hostEnded, settle: true });
      expect(ended.logged('slack_prompt_failed')).toEqual([{ installId: INSTALL_ID, kind: 'host', stage: 'remember', code }]);
    },
  );

  it("the agent's list is full (grant-limit): the line says so; for now while live, nothing kept once ended; logged by code", async () => {
    const refuse = (): never => {
      throw new PluginError({ code: 'grant-limit', plugin: 'fake-host-grants', message: 'x' });
    };
    const live = world({}, { answer: refuse });
    expect(await live.click(live.open())).toEqual({ line: COPY.hostAllowedListFull, settle: true });
    expect(live.allowlist).toEqual(new Set([HOST]));
    expect(live.logged('slack_prompt_failed')).toEqual([
      { installId: INSTALL_ID, kind: 'host', stage: 'remember', code: 'grant-limit' },
    ]);

    const ended = world({ ended: true }, { answer: refuse });
    expect(await ended.click(ended.open())).toEqual({ line: COPY.hostEndedListFull, settle: true });
    expect(ended.logged('slack_prompt_failed')).toEqual([
      { installId: INSTALL_ID, kind: 'host', stage: 'remember', code: 'grant-limit' },
    ]);
  });

  it("an answer from the allowed sites it can't read: it may have kept it, so not 'try again', but never 'from now on': logged by code", async () => {
    for (const unreadable of [undefined, null, 'created', [], {}, { created: 'yes' }, { created: 1 }]) {
      const w = world({}, { answer: () => unreadable });
      expect(await w.click(w.open()), JSON.stringify(unreadable)).toEqual({ line: COPY.hostAllowedForNow, settle: true });
      expect(w.logged('slack_prompt_failed'), JSON.stringify(unreadable)).toEqual([
        { installId: INSTALL_ID, kind: 'host', stage: 'remember', code: 'bad-response' },
      ]);
    }
    const ended = world({ ended: true }, { answer: () => ({ created: 'yes' }) });
    expect(await ended.click(ended.open())).toEqual({ line: COPY.hostEnded, settle: true });
  });

  it("any other failure of the allowed sites is the gate's, thrown as it is: the asker can try again, and the retry keeps it (both calls are idempotent)", async () => {
    const down = new PluginError({ code: 'store-unavailable', plugin: 'fake-host-grants', message: 'database down' });
    let failing = true;
    const w = world(
      {},
      {
        answer: () => {
          if (failing) throw down;
          return { created: true };
        },
      },
    );
    const prompt = w.open();
    await expect(w.click(prompt)).rejects.toBe(down);
    expect(w.calls).toHaveLength(1);
    expect(w.remembered).toHaveLength(1);
    expect(w.lines).toEqual([]);

    // The gate opens the prompt again ("try again"); the asker's second click goes through both again.
    failing = false;
    expect(await w.click(prompt)).toEqual({ line: COPY.hostAllowed, settle: true });
    expect(w.order).toEqual(['add-host', 'remember', 'add-host', 'remember']);
    expect(w.allowlist).toEqual(new Set([HOST]));
    expect(w.lines).toEqual([]);
  });

  it("past the bus's deadline, keeping it fails only once the allowed sites' call has settled: nothing it started still runs when the gate lets the prompt go", async () => {
    vi.useFakeTimers();
    const keptAnswers = deferred();
    const w = world({}, { timeoutMs: 1_000, until: keptAnswers.promise });
    let settled = false;
    const outcome = w
      .click(w.open())
      .finally(() => {
        settled = true;
      })
      .then(
        () => 'answered',
        (err: unknown) => err,
      );

    // Well past the bus's deadline, the allowed sites are still working on it: so is the answer.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(settled).toBe(false);

    keptAnswers.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toMatchObject({ name: 'PluginError', code: 'timeout' });
    expect(w.order).toEqual(['add-host', 'remember']);
  });

  it('nothing is kept unless the live add answered first: not for a refusal, a failure, an answer it cannot read, no proxy, a Deny or a host past HOST_RE', async () => {
    const notOwner = world({ owner: 'usr_ada' });
    await notOwner.click(notOwner.open());
    expect(notOwner.remembered, 'forbidden').toEqual([]);

    const refused = world({
      answer: () => {
        throw new PluginError({ code: 'invalid-host', plugin: 'fake-credential-proxy', message: 'invalid host' });
      },
    });
    await refused.click(refused.open());
    expect(refused.remembered, 'invalid-host').toEqual([]);

    const down = world({
      answer: () => {
        throw new PluginError({ code: 'store-unavailable', plugin: 'fake-credential-proxy', message: 'proxy down' });
      },
    });
    await expect(down.click(down.open())).rejects.toMatchObject({ code: 'store-unavailable' });
    expect(down.remembered, 'store-unavailable').toEqual([]);

    const unreadable = world({ answer: () => null });
    await unreadable.click(unreadable.open());
    expect(unreadable.remembered, 'unreadable').toEqual([]);

    const noProxy = world('absent');
    await noProxy.click(noProxy.open());
    expect(noProxy.remembered, 'no proxy').toEqual([]);

    const denied = world();
    await denied.click(denied.open(), 'deny');
    expect(denied.remembered, 'deny').toEqual([]);

    const hostile = world();
    await hostile.click(hostile.open({ kind: 'host', host: '<!channel>', sessionId: SESSION }));
    expect(hostile.remembered, '<!channel>').toEqual([]);
  });

  it("Allow by a user the proxy says doesn't own the session: the prompt closes, nothing is let through, logged by code", async () => {
    const w = world({ owner: 'usr_ada' });
    expect(await w.click(w.open())).toEqual({ line: COPY.promptClosed, settle: true });
    expect(w.calls).toHaveLength(1);
    expect(w.allowlist.size).toBe(0);
    expect(w.logged('slack_prompt_failed')).toEqual([
      { installId: INSTALL_ID, kind: 'host', stage: 'add-host', code: 'forbidden' },
    ]);
  });

  it('a host the proxy refuses (invalid-host): the prompt closes, logged by code', async () => {
    const w = world({
      answer: () => {
        throw new PluginError({ code: 'invalid-host', plugin: 'fake-credential-proxy', message: 'invalid host' });
      },
    });
    expect(await w.click(w.open())).toEqual({ line: COPY.promptClosed, settle: true });
    expect(w.logged('slack_prompt_failed')).toEqual([
      { installId: INSTALL_ID, kind: 'host', stage: 'add-host', code: 'invalid-host' },
    ]);
  });

  it("any other failure is the gate's, thrown as it is: the asker can try again (adding a host twice changes nothing)", async () => {
    const down = new PluginError({ code: 'store-unavailable', plugin: 'fake-credential-proxy', message: 'proxy down' });
    const w = world({
      answer: () => {
        throw down;
      },
    });
    await expect(w.click(w.open())).rejects.toBe(down);
    expect(w.calls).toHaveLength(1);
  });

  it("past the bus's deadline, it fails only once the proxy's call has settled: nothing it started still runs when the gate lets the prompt go", async () => {
    vi.useFakeTimers();
    const proxyAnswers = deferred();
    const w = world({ timeoutMs: 1_000, until: proxyAnswers.promise });
    let settled = false;
    const outcome = w
      .click(w.open())
      .finally(() => {
        settled = true;
      })
      .then(
        () => 'answered',
        (err: unknown) => err,
      );

    // Well past the bus's deadline, the proxy is still working on it: so is the answer.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(settled).toBe(false);

    proxyAnswers.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toMatchObject({ name: 'PluginError', code: 'timeout' });
    expect(w.calls).toHaveLength(1);
  });

  it("an answer it can't read: the prompt closes (it may have acted), logged by code", async () => {
    for (const unreadable of [undefined, null, 'added', [], {}, { added: 'yes' }, { added: 1 }]) {
      const w = world({ answer: () => unreadable });
      expect(await w.click(w.open()), JSON.stringify(unreadable)).toEqual({ line: COPY.promptClosed, settle: true });
      expect(w.logged('slack_prompt_failed'), JSON.stringify(unreadable)).toEqual([
        { installId: INSTALL_ID, kind: 'host', stage: 'add-host', code: 'bad-response' },
      ]);
    }
  });

  it('no proxy:add-host on the bus: the prompt closes, and nothing is called', async () => {
    const w = world('absent');
    expect(await w.click(w.open())).toEqual({ line: COPY.promptClosed, settle: true });
    expect(w.calls).toEqual([]);
  });

  it('Deny: nothing is called, and the prompt says so', async () => {
    const w = world();
    expect(await w.click(w.open(), 'deny')).toEqual({ line: COPY.hostDenied, settle: true });
    expect(w.calls).toEqual([]);
    expect(w.allowlist.size).toBe(0);
    expect(w.lines).toEqual([]);
  });

  it('a host past HOST_RE never reaches the proxy, whatever the prompt holds: the prompt closes, logged by code', async () => {
    // The registry bounds a host's length only; the answer checks the host again before it acts.
    for (const host of ['<!channel>', 'a b', 'EXAMPLE.com', 'api.example.com:443']) {
      const w = world();
      expect(await w.click(w.open({ kind: 'host', host, sessionId: SESSION })), host).toEqual({
        line: COPY.promptClosed,
        settle: true,
      });
      expect(w.calls, host).toEqual([]);
      expect(w.logged('slack_prompt_failed'), host).toEqual([
        { installId: INSTALL_ID, kind: 'host', stage: 'add-host', code: 'invalid-host' },
      ]);
    }
  });

  it("a prompt about anything else is not this answer's: it closes, and nothing is called", async () => {
    const w = world();
    const held = w.open({ kind: 'decision', decisionId: 'dec_0001' });
    expect(await w.click(held)).toEqual({ line: COPY.promptClosed, settle: true });
    expect(await w.click(held, 'deny')).toEqual({ line: COPY.promptClosed, settle: true });
    expect(w.calls).toEqual([]);
    expect(w.remembered).toEqual([]);
  });

  it("an action this build doesn't know does nothing", async () => {
    const w = world();
    expect(await w.click(w.open(), 'maybe' as PromptAction)).toEqual({ line: COPY.promptClosed, settle: true });
    expect(w.calls).toEqual([]);
    expect(w.remembered).toEqual([]);
  });

  it('every answer is one of its COPY lines, and settles: the redraw is mrkdwn, so nothing else may reach it', async () => {
    const outs: Answer[] = [];
    const allowed = world();
    outs.push(await allowed.click(allowed.open()));
    const notKept = world({}, 'absent');
    outs.push(await notKept.click(notKept.open()));
    const ended = world({ ended: true }, 'absent');
    outs.push(await ended.click(ended.open()));
    const notOwner = world({ owner: 'usr_ada' });
    outs.push(await notOwner.click(notOwner.open()));
    const unreadable = world({ answer: () => null });
    outs.push(await unreadable.click(unreadable.open()));
    const absent = world('absent');
    outs.push(await absent.click(absent.open()));
    const denied = world();
    outs.push(await denied.click(denied.open(), 'deny'));
    const hostile = world();
    outs.push(await hostile.click(hostile.open({ kind: 'host', host: '<!channel>', sessionId: SESSION })));
    const full = (): never => {
      throw new PluginError({ code: 'grant-limit', plugin: 'fake-host-grants', message: 'x' });
    };
    const fullLive = world({}, { answer: full });
    outs.push(await fullLive.click(fullLive.open()));
    const fullEnded = world({ ended: true }, { answer: full });
    outs.push(await fullEnded.click(fullEnded.open()));

    const lines = new Set<string>([
      COPY.hostAllowed,
      COPY.hostAllowedForNow,
      COPY.hostEnded,
      COPY.hostAllowedListFull,
      COPY.hostEndedListFull,
      COPY.hostDenied,
      COPY.promptClosed,
    ]);
    for (const out of outs) {
      expect(lines.has(out.line), out.line).toBe(true);
      expect(out.settle).toBe(true);
    }
    expect(new Set(outs.map((o) => o.line))).toEqual(lines);
  });

  it('logs name the install, the kind, a stage and a code: never the host, the session, an id, a user or a token', async () => {
    const lines: Line[] = [];
    const notOwner = world({ owner: 'usr_ada' });
    const prompt = notOwner.open();
    await notOwner.click(prompt);
    lines.push(...notOwner.lines);
    const unreadable = world({ answer: () => ({ added: HOST }) });
    await unreadable.click(unreadable.open());
    lines.push(...unreadable.lines);
    const hostile = world();
    await hostile.click(hostile.open({ kind: 'host', host: '<!channel>', sessionId: SESSION }));
    lines.push(...hostile.lines);
    // The allowed sites are full: its error names the host, and the log still doesn't.
    const full = world(
      {},
      {
        answer: () => {
          throw new PluginError({ code: 'grant-limit', plugin: 'fake-host-grants', message: `no room for ${HOST} on agt_mel` });
        },
      },
    );
    await full.click(full.open());
    lines.push(...full.lines);

    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(line.msg).toBe('slack_prompt_failed');
      expect(Object.keys(line.fields).sort()).toEqual(['code', 'installId', 'kind', 'stage']);
    }
    const all = JSON.stringify(lines);
    for (const leak of [HOST, '<!channel>', SESSION, 'usr_mel', 'usr_ada', 'agt_mel', 'conv_mel_dm', BOT_TOKEN, prompt.id]) {
      expect(all, leak).not.toContain(leak);
    }
  });
});

// ── A connector the agent asked to use (request_connector's card) ──────────

const PUBLIC_ORIGIN = 'https://ax.example';
/** Today in the web app, where the same request waits (channel-web keeps connector cards there). */
const TODAY = 'https://ax.example/workspace';
const CONVERSATION_GET = 'conversations:get';

/** A bus with exactly these services on it, each answering nothing in particular. */
function busWith(...hooks: string[]): HookBus {
  const bus = new HookBus({ stallWarnMs: Number.POSITIVE_INFINITY });
  for (const hook of hooks) bus.registerService(hook, 'fake', async () => ({}));
  return bus;
}

const CONNECTOR_ID = 'help-desk';
const CONNECTOR_PROMPT: PromptSubject = { kind: 'connector', connectorId: CONNECTOR_ID };
const CONNECTOR_SUBJECT = COPY.connectorSubject(CONNECTOR_ID, 'Help desk');
const CONNECTOR_GET = 'connectors:get';
const ATTACH = 'agents:attach-connector';
const ADD_HOOKS = [CONVERSATION_GET, CONNECTOR_GET, ATTACH] as const;

interface ConnectorOptions {
  /** One hook's answer, instead of the plugin's own: this, or this throw. */
  conversation?: () => unknown;
  connector?: () => unknown;
  attach?: () => unknown;
  /** The attach's bus deadline, as a registration would set it. */
  attachTimeoutMs?: number;
  /** The attach answers only once this settles. */
  attachUntil?: Promise<void>;
  /** One of the three services is not on the bus. */
  absent?: (typeof ADD_HOOKS)[number];
}

/**
 * A connector answer on a bus that answers as the plugins do: Mel's own DM
 * conversation (anyone else's is `not-found`), a connector shared with
 * everyone that needs no key, and an attach that says whether it changed
 * anything. Each records its call, in order.
 */
function connectorWorld(o: ConnectorOptions = {}) {
  const lines: Line[] = [];
  const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => {
    lines.push({ level, msg, fields: { ...fields } });
  };
  const logger: Logger = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: () => logger };
  const bus = new HookBus({ stallWarnMs: Number.POSITIVE_INFINITY });
  const calls: Array<{ hook: string; ctx: AgentContext; input: unknown }> = [];
  const service = (hook: (typeof ADD_HOOKS)[number], fixed: (() => unknown) | undefined, answer: (input: never) => unknown) => {
    if (o.absent === hook) return;
    bus.registerService(
      hook,
      'fake',
      async (ctx, input) => {
        calls.push({ hook, ctx, input: JSON.parse(JSON.stringify(input)) as unknown });
        if (hook === ATTACH) await o.attachUntil;
        return fixed !== undefined ? fixed() : answer(input as never);
      },
      hook === ATTACH && o.attachTimeoutMs !== undefined ? { timeoutMs: o.attachTimeoutMs } : {},
    );
  };
  service(CONVERSATION_GET, o.conversation, ({ conversationId, userId }: { conversationId: string; userId: string }) => {
    if (conversationId !== 'conv_mel_dm' || userId !== 'usr_mel') throw refusal('not-found');
    return { conversation: { conversationId, userId, agentId: 'agt_mel', title: null }, turns: [] };
  });
  service(CONNECTOR_GET, o.connector, ({ connectorId }: { connectorId: string }) => ({
    connector: { id: connectorId, name: 'Help desk', keyMode: 'workspace', capabilities: { credentials: [{ slot: 'token', kind: 'api-key' }] } },
    ownerUserId: 'usr_admin',
  }));
  service(ATTACH, o.attach, () => ({ agent: { id: 'agt_mel' }, changed: true }));

  const prompts = createPromptRegistry({
    now: () => Date.parse('2026-11-14T12:00:00.000Z'),
    randomBytes: (size) => Buffer.alloc(size, 1),
    ttlMs: PROMPT_TTL_MS,
    max: PROMPT_MAX,
  });
  const answer = createConnectorAnswer({ bus, publicOrigin: PUBLIC_ORIGIN });
  return {
    calls,
    lines,
    hooks: (): string[] => calls.map((c) => c.hook),
    /** Open a prompt and click it, as the gate runs an answer: the prompt's user, agent and conversation. */
    async click(action: PromptAction = 'allow', c: PromptContext = MEL_DM, subject = CONNECTOR_PROMPT): Promise<Answer> {
      const prompt = prompts.add(c, subject, CONNECTOR_SUBJECT);
      prompts.posted(prompt.id, PROMPT_TS);
      const ctx = makeAgentContext({
        sessionId: 'channel-slack',
        agentId: prompt.agentId,
        userId: prompt.userId,
        conversationId: prompt.conversationId,
        logger,
      });
      return answer(ctx, prompt, action, { install: INSTALL, botToken: BOT_TOKEN, messageTs: PROMPT_TS });
    },
  };
}

const refusal = (code: string): PluginError => new PluginError({ code, plugin: 'fake', message: `refused ${CONNECTOR_ID}` });
const throwing = (err: unknown) => () => {
  throw err;
};

describe('connectorPromptFor: how a connector card is asked about in Slack', () => {
  const card = (needs: 'nothing' | 'sign-in' | 'key') =>
    ({ kind: 'connector', connectorId: CONNECTOR_ID, name: 'Help desk', needs }) as const;

  it('one that needs nothing else: Allow and Deny', () => {
    expect(connectorPromptFor(card('nothing'), busWith(...ADD_HOOKS))).toEqual({ kind: 'buttons', subjectText: CONNECTOR_SUBJECT });
  });

  it.each(['sign-in', 'key'] as const)('one that needs a %s: a link to the web app, never buttons', (needs) => {
    expect(connectorPromptFor(card(needs), busWith(...ADD_HOOKS))).toEqual({ kind: 'web', subjectText: CONNECTOR_SUBJECT });
  });

  it.each(ADD_HOOKS)('without %s on the bus: a link, not a button that fails', (absent) => {
    const bus = busWith(...ADD_HOOKS.filter((h) => h !== absent));
    expect(connectorPromptFor(card('nothing'), bus).kind).toBe('web');
  });
});

describe('createConnectorAnswer: Allow and Deny on a connector prompt', () => {
  it("Allow: the prompt's conversation and the connector are read back, then it is added as the prompt's own user, never as an admin", async () => {
    const w = connectorWorld();
    expect(await w.click()).toEqual({ line: COPY.connectorAllowed, settle: true });
    expect(w.calls.map(({ hook, input }) => ({ hook, input }))).toEqual([
      { hook: CONVERSATION_GET, input: { conversationId: 'conv_mel_dm', userId: 'usr_mel' } },
      { hook: CONNECTOR_GET, input: { userId: 'usr_mel', connectorId: CONNECTOR_ID } },
      { hook: ATTACH, input: { actor: { userId: 'usr_mel', isAdmin: false }, agentId: 'agt_mel', connectorId: CONNECTOR_ID } },
    ]);
    expect(w.calls[2]!.ctx.userId).toBe('usr_mel');
    expect(w.lines).toEqual([]);
  });

  it('already on the agent (`changed: false`): added all the same', async () => {
    const w = connectorWorld({ attach: () => ({ changed: false }) });
    expect(await w.click()).toEqual({ line: COPY.connectorAllowed, settle: true });
  });

  it("the admin's OAuth client secret is nobody's to type: still only a yes", async () => {
    const credentials = [{ slot: 'OAUTH_CLIENT_SECRET', kind: 'api-key', headerName: 'x-s' }];
    const w = connectorWorld({ connector: () => ({ connector: { keyMode: 'personal', capabilities: { credentials } } }) });
    expect(await w.click()).toEqual({ line: COPY.connectorAllowed, settle: true });
    expect(w.hooks()).toEqual([...ADD_HOOKS]);
    expect(w.lines).toEqual([]);
  });

  it("someone who may no longer change this agent's connectors is told so, and nothing changes", async () => {
    const w = connectorWorld({ attach: throwing(refusal('forbidden')) });
    expect(await w.click()).toEqual({ line: COPY.connectorNotAllowed, settle: true });
    expect(w.lines.map((l) => l.fields)).toEqual([
      { installId: INSTALL_ID, kind: 'connector', stage: 'attach', code: 'forbidden' },
    ]);
  });

  /** Each way it can't be added from here: what is called before it stops, and the stage and code it logs. */
  const stopped: Array<[string, ConnectorOptions, string[], string, string]> = [
    ["the conversation isn't theirs", { conversation: throwing(refusal('not-found')) }, [CONVERSATION_GET], 'ownership', 'not-found'],
    ['the agent is out of their reach', { conversation: throwing(refusal('forbidden')) }, [CONVERSATION_GET], 'ownership', 'forbidden'],
    ["the conversation is another agent's", { conversation: () => ({ conversation: { agentId: 'agt_other' } }) }, [CONVERSATION_GET], 'ownership', 'other-agent'],
    ["the conversation can't be read", { conversation: () => null }, [CONVERSATION_GET], 'ownership', 'bad-response'],
    ['the connector is gone', { connector: throwing(refusal('not-found')) }, [CONVERSATION_GET, CONNECTOR_GET], 'connector', 'not-found'],
    ["the connector can't be read", { connector: () => ({}) }, [CONVERSATION_GET, CONNECTOR_GET], 'connector', 'bad-response'],
    [
      "what it takes can't be read",
      { connector: () => ({ connector: { keyMode: 'workspace', capabilities: {} } }) },
      [CONVERSATION_GET, CONNECTOR_GET],
      'connector',
      'bad-response',
    ],
    [
      'it needs a sign-in now',
      { connector: () => ({ connector: { keyMode: 'workspace', capabilities: { credentials: [{ slot: 'login', kind: 'oauth' }] } } }) },
      [CONVERSATION_GET, CONNECTOR_GET],
      'connector',
      'needs-changed',
    ],
    [
      "it needs a key of the agent's own now",
      { connector: () => ({ connector: { keyMode: 'personal', capabilities: { credentials: [{ slot: 'token', kind: 'api-key' }] } } }) },
      [CONVERSATION_GET, CONNECTOR_GET],
      'connector',
      'needs-changed',
    ],
    [
      // Without a header it is an ordinary key by that name.
      'it needs a key now, one named like the client secret',
      { connector: () => ({ connector: { keyMode: 'personal', capabilities: { credentials: [{ slot: 'OAUTH_CLIENT_SECRET', kind: 'api-key' }] } } }) },
      [CONVERSATION_GET, CONNECTOR_GET],
      'connector',
      'needs-changed',
    ],
    ['the agent is gone', { attach: throwing(refusal('not-found')) }, [...ADD_HOOKS], 'attach', 'not-found'],
    ["the attach's answer can't be read", { attach: () => ({ changed: 'yes' }) }, [...ADD_HOOKS], 'attach', 'bad-response'],
    ...ADD_HOOKS.map((absent): (typeof stopped)[number] => [`${absent} left the bus`, { absent }, [], 'attach', 'unavailable']),
  ];
  it.each(stopped)('%s: the web app finishes it, logged by code', async (_name, o, hooks, stage, code) => {
    const w = connectorWorld(o);
    expect(await w.click()).toEqual({ line: COPY.connectorFailed(TODAY), settle: true });
    expect(w.hooks()).toEqual(hooks);
    expect(w.lines).toEqual([
      { level: 'warn', msg: 'slack_prompt_failed', fields: { installId: INSTALL_ID, kind: 'connector', stage, code } },
    ]);
    // Never the connector, a person, the agent, the conversation or a token.
    expect(JSON.stringify(w.lines)).not.toMatch(/help-desk|Help desk|usr_|agt_|conv_|xoxb/);
  });

  it("a prompt whose user doesn't own the conversation adds nothing", async () => {
    const w = connectorWorld();
    expect(await w.click('allow', { ...MEL_DM, userId: 'usr_ada' })).toEqual({ line: COPY.connectorFailed(TODAY), settle: true });
    expect(w.hooks()).toEqual([CONVERSATION_GET]);
  });

  it("any other failure is the gate's, thrown as it is: the asker can try again", async () => {
    const down = refusal('store-unavailable');
    for (const o of [{ conversation: throwing(down) }, { connector: throwing(down) }, { attach: throwing(down) }]) {
      await expect(connectorWorld(o).click()).rejects.toBe(down);
    }
  });

  it("past the bus's deadline, the add fails only once it has settled: nothing it started still runs when the gate lets the prompt go", async () => {
    vi.useFakeTimers();
    const attachAnswers = deferred();
    const w = connectorWorld({ attachTimeoutMs: 1_000, attachUntil: attachAnswers.promise });
    let settled = false;
    const outcome = w
      .click()
      .finally(() => {
        settled = true;
      })
      .then(
        () => 'answered',
        (err: unknown) => err,
      );

    await vi.advanceTimersByTimeAsync(5_000);
    expect(settled).toBe(false);

    attachAnswers.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toMatchObject({ name: 'PluginError', code: 'timeout' });
    expect(w.hooks()).toEqual([...ADD_HOOKS]);
  });

  it("Deny calls nothing; a button it doesn't know, or another kind of prompt, closes", async () => {
    const w = connectorWorld();
    expect(await w.click('deny')).toEqual({ line: COPY.connectorDenied, settle: true });
    const other = connectorWorld();
    expect(await other.click('maybe' as PromptAction)).toEqual({ line: COPY.promptClosed, settle: true });
    const host = connectorWorld();
    expect(await host.click('allow', MEL_DM, HOST_PROMPT)).toEqual({ line: COPY.promptClosed, settle: true });
    expect([...w.calls, ...other.calls, ...host.calls]).toEqual([]);
  });
});
