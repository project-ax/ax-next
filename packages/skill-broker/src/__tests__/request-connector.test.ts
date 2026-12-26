import { describe, it, expect } from 'vitest';
import { HookBus, makeAgentContext, PluginError, type AgentContext } from '@ax/core';
import { createSkillBrokerPlugin } from '../plugin.js';
import {
  REQUEST_CONNECTOR_DESCRIPTOR,
  CONNECTOR_REQUESTED_MESSAGE,
  CONNECTOR_OUTSIDER_MESSAGE,
} from '../tools/request-connector.js';

const ctx = makeAgentContext({ sessionId: 's', agentId: 'agt', userId: 'usr', conversationId: 'cnv_1' });

interface Slot { slot: string; kind: string; headerName?: string }
interface Conn { id: string; name: string; keyMode?: string; credentials?: Slot[] }

interface Opts {
  connectors?: Conn[];
  effective?: string[];
  allowed?: boolean;
  agent?: Record<string, unknown>;
  ownerName?: string | null;
  /** Still in the list, gone by the time it is read. */
  deletedMeanwhile?: string[];
  getFails?: boolean;
  /** Vault rows nobody saved. Every other row is there. */
  missingRefs?: string[];
  /** What `credentials:has` does instead of answering, or `absent` for no such service. */
  vault?: 'absent' | 'throws' | 'garbage';
}

const HELPDESK: Conn = { id: 'help-desk', name: 'Help desk' };

async function setup(opts: Opts = {}) {
  const bus = new HookBus();
  const connectors = opts.connectors ?? [HELPDESK];
  const cards: unknown[] = [];
  const cardCtxs: AgentContext[] = [];
  const asks: Record<string, unknown[]> = {};
  const record = (hook: string, input: unknown): void => {
    (asks[hook] ??= []).push(input);
  };
  const registered: string[] = [];
  bus.registerService('tool:register', 'disp', async (_c, d: unknown) => {
    registered.push((d as { name: string }).name);
    return { ok: true };
  });
  bus.registerService('agents:resolve', 'agents', async (_c, input: unknown) => {
    record('resolve', input);
    return {
      agent: {
        id: 'agt',
        ownerId: 'usr_dana',
        ownerType: 'user',
        displayName: 'Fern',
        connectorAttachments: ['attached-one'],
        connectorExclusions: ['excluded-one'],
        ...opts.agent,
      },
    };
  });
  bus.registerService('agents:can-manage-connectors', 'agents', async (_c, input: unknown) => {
    record('can-manage', input);
    return { allowed: opts.allowed ?? true };
  });
  bus.registerService('auth:get-user', 'auth', async (_c, input: unknown) => {
    record('get-user', input);
    return { id: 'usr_dana', email: 'dana@example.com', displayName: opts.ownerName === undefined ? 'Dana' : opts.ownerName };
  });
  bus.registerService('connectors:list', 'connectors', async (_c, input: unknown) => {
    record('list', input);
    return {
      connectors: connectors.map((c) => ({ id: c.id, name: c.name, usageNote: 'secret note', keyMode: c.keyMode ?? 'personal' })),
    };
  });
  bus.registerService('connectors:list-effective', 'connectors', async (_c, input: unknown) => {
    record('list-effective', input);
    return { connectors: (opts.effective ?? []).map((id) => ({ summary: { id } })) };
  });
  bus.registerService('connectors:get', 'connectors', async (_c, input: unknown) => {
    record('get', input);
    const id = (input as { connectorId: string }).connectorId;
    if (opts.getFails) throw new Error('store down');
    const found = opts.deletedMeanwhile?.includes(id) ? undefined : connectors.find((c) => c.id === id);
    if (!found) throw new PluginError({ code: 'not-found', plugin: 'connectors', message: 'no' });
    return {
      connector: {
        id: found.id,
        name: found.name,
        keyMode: found.keyMode ?? 'personal',
        capabilities: {
          allowedHosts: ['api.secret-host.example'],
          credentials: found.credentials ?? [],
        },
      },
    };
  });
  if (opts.vault !== 'absent') {
    bus.registerService('credentials:has', 'vault', async (c, input: unknown) => {
      record('has', { ...(input as object), agentId: c.agentId });
      if (opts.vault === 'throws') throw new Error('vault detail: hunter2');
      if (opts.vault === 'garbage') return { present: 'yes' };
      return { present: !(opts.missingRefs ?? []).includes((input as { ref: string }).ref) };
    });
  }
  bus.subscribe('chat:permission-request', 'test', async (c, payload) => {
    cards.push(payload);
    cardCtxs.push(c);
    return undefined;
  });
  await createSkillBrokerPlugin().init({ bus, config: {} });
  const call = (connectorId: unknown, as: AgentContext = ctx) =>
    bus.call<unknown, Record<string, unknown>>('tool:execute:request_connector', as, {
      id: 't1',
      name: 'request_connector',
      input: { connectorId },
    });
  return { bus, call, cards, cardCtxs, asks, registered };
}

describe('request_connector', () => {
  it('registers a host tool and the manifest declares it', async () => {
    const h = await setup();
    expect(h.registered).toContain('request_connector');
    expect(REQUEST_CONNECTOR_DESCRIPTOR.executesIn).toBe('host');
    expect(createSkillBrokerPlugin().manifest.registers).toContain('tool:execute:request_connector');
    const optional = (createSkillBrokerPlugin().manifest.optionalCalls ?? []).map((c) => c.hook);
    for (const hook of [
      'agents:resolve',
      'agents:can-manage-connectors',
      'connectors:list',
      'connectors:get',
      'connectors:list-effective',
      'auth:get-user',
    ]) {
      expect(optional).toContain(hook);
    }
  });

  // Skills aren't looked up, asked for or installed: every agent has them already.
  it('is all this plugin offers, and it needs nothing about skills', async () => {
    const h = await setup();
    expect(h.registered).toEqual(['request_connector']);
    const { registers, calls, optionalCalls } = createSkillBrokerPlugin().manifest;
    expect(registers).toEqual(['tool:execute:request_connector']);
    expect(calls).toEqual(['tool:register']);
    expect((optionalCalls ?? []).filter((c) => /^(skills|catalog):/.test(c.hook))).toEqual([]);
  });

  it('says what it is doing in a phrase short enough for the activity line', () => {
    expect(REQUEST_CONNECTOR_DESCRIPTOR.activityPhrase).toBeTruthy();
    expect(REQUEST_CONNECTOR_DESCRIPTOR.activityPhrase!.length).toBeLessThanOrEqual(40);
  });

  it('after a card, the answer says nothing is added yet and to stop there, and names no tool', () => {
    const said = CONNECTOR_REQUESTED_MESSAGE.toLowerCase();
    expect(said).toContain('not added yet');
    expect(said).toContain('end your turn');
    expect(said).toContain("don't try to do the same thing another way");
    // Naming a tool in a "don't" primes the model toward it: no snake_case word, nor a one-word tool.
    expect(CONNECTOR_REQUESTED_MESSAGE).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
    expect(CONNECTOR_REQUESTED_MESSAGE).not.toMatch(/\b(curl|bash|wget|fetch)\b/i);
  });

  // A real model told four of six people that it had asked their admin. They had the card themselves.
  it('after a card, the answer says whose yes it takes, in the words Slack’s note looks for', () => {
    expect(CONNECTOR_REQUESTED_MESSAGE).toContain('The user has been asked to approve this connector');
    expect(CONNECTOR_REQUESTED_MESSAGE).toMatch(/It takes their yes and nobody else's: .*no admin/);
    expect(CONNECTOR_REQUESTED_MESSAGE).toContain('it needs their OK');
  });

  it('fires one card under the tool ctx for a connector the agent lacks', async () => {
    const h = await setup();
    const out = await h.call('help-desk');
    expect(out).toEqual({ status: 'requested', connectorId: 'help-desk', message: CONNECTOR_REQUESTED_MESSAGE });
    expect(h.cards).toEqual([{ kind: 'connector', connectorId: 'help-desk', name: 'Help desk', needs: 'nothing' }]);
    expect(h.cardCtxs[0]!.conversationId).toBe('cnv_1');
    expect(h.asks['list']).toEqual([{ userId: 'usr' }]);
    expect(h.asks['list-effective']).toEqual([
      { userId: 'usr', attachmentIds: ['attached-one'], exclusions: ['excluded-one'] },
    ]);
    // The workspace-admin bit is never claimed: a card only for someone who can complete it.
    expect(h.asks['can-manage']).toEqual([{ actor: { userId: 'usr', isAdmin: false }, agentId: 'agt' }]);
  });

  it.each([
    ['an OAuth slot', { credentials: [{ slot: 'SIGN_IN', kind: 'oauth' }] }, 'sign-in'],
    ['an OAuth slot beside a key', { credentials: [{ slot: 'K', kind: 'api-key' }, { slot: 'O', kind: 'oauth' }] }, 'sign-in'],
    ['a shared sign-in', { keyMode: 'workspace', credentials: [{ slot: 'O', kind: 'oauth' }] }, 'sign-in'],
    ['a personal api key', { keyMode: 'personal', credentials: [{ slot: 'API_KEY', kind: 'api-key' }] }, 'key'],
    ['a shared api key', { keyMode: 'workspace', credentials: [{ slot: 'API_KEY', kind: 'api-key' }] }, 'nothing'],
    ['no credential', { credentials: [] }, 'nothing'],
    ['a lone slot named like the client secret', { credentials: [{ slot: 'OAUTH_CLIENT_SECRET', kind: 'api-key' }] }, 'key'],
    [
      'only the admin OAuth client secret, sent in a header of its own',
      { credentials: [{ slot: 'OAUTH_CLIENT_SECRET', kind: 'api-key', headerName: 'x-s' }] },
      'nothing',
    ],
  ])('needs: %s', async (_label, extra, needs) => {
    const h = await setup({ connectors: [{ ...HELPDESK, ...(extra as Partial<Conn>) }] });
    await h.call('help-desk');
    expect(h.cards).toEqual([{ kind: 'connector', connectorId: 'help-desk', name: 'Help desk', needs }]);
  });

  // The key an admin saves for everyone. Without it the connector can't work, so
  // no channel may ever draw a card for it.
  describe('a shared key', () => {
    const shared = (credentials: Slot[]): Conn => ({ ...HELPDESK, keyMode: 'workspace', credentials });
    const ONE = [{ slot: 'API_KEY', kind: 'api-key' }];

    it('nobody saved it: no card, and the message says who can', async () => {
      const h = await setup({ connectors: [shared(ONE)], missingRefs: ['account:help-desk'] });
      expect(await h.call('help-desk')).toEqual({
        ok: false,
        status: 'not-allowed',
        connectorId: 'help-desk',
        message: "Help desk isn't ready yet. An admin still needs to add its key.",
      });
      expect(h.cards).toEqual([]);
    });

    // The rows @ax/connectors' plan writes, minus the admin's own OAuth client
    // secret. channel-web's refs contract test holds this rule to the other copies of it.
    it.each<[string, Slot[], string[]]>([
      ['one key', ONE, ['account:help-desk']],
      ['a lone slot named like the client secret', [{ slot: 'OAUTH_CLIENT_SECRET', kind: 'api-key' }], ['account:help-desk']],
      ['a header key alone', [{ slot: 'K', kind: 'api-key', headerName: 'x-k' }], ['account:help-desk:K']],
      [
        'two keys',
        [{ slot: 'A', kind: 'api-key' }, { slot: 'B', kind: 'api-key' }],
        ['account:help-desk:A', 'account:help-desk:B'],
      ],
      [
        'one key beside a header key',
        [{ slot: 'A', kind: 'api-key' }, { slot: 'H', kind: 'api-key', headerName: 'x-h' }],
        ['account:help-desk', 'account:help-desk:H'],
      ],
      [
        'a key beside the admin OAuth client secret',
        [{ slot: 'A', kind: 'api-key' }, { slot: 'OAUTH_CLIENT_SECRET', kind: 'api-key', headerName: 'x-s' }],
        ['account:help-desk'],
      ],
    ])('asks about the rows it is kept in, as this turn: %s', async (_label, credentials, refs) => {
      const h = await setup({ connectors: [shared(credentials)] });
      expect((await h.call('help-desk')).status).toBe('requested');
      expect(h.asks['has']).toEqual(refs.map((ref) => ({ ref, userId: 'usr', agentId: 'agt' })));
      for (const ref of refs) {
        const missing = await setup({ connectors: [shared(credentials)], missingRefs: [ref] });
        expect((await missing.call('help-desk')).status).toBe('not-allowed');
        expect(missing.cards).toEqual([]);
      }
    });

    it.each(['absent', 'throws', 'garbage'] as const)(
      'the check itself fails (%s): no card, and it says so without the vault\'s words',
      async (vault) => {
        const h = await setup({ connectors: [shared(ONE)], vault });
        const out = await h.call('help-desk');
        expect(out).toEqual({
          ok: false,
          status: 'not-allowed',
          connectorId: 'help-desk',
          message:
            "Help desk couldn't be checked just now, so nobody was asked. " +
            'Tell the user in one short sentence, and that they can try again in a little while.',
        });
        expect(h.cards).toEqual([]);
      },
    );

    it.each<[string, Conn]>([
      ['no credential', { ...HELPDESK, keyMode: 'workspace' }],
      ['a key each agent has of its own', { ...HELPDESK, credentials: ONE }],
      ['a sign-in', shared([{ slot: 'O', kind: 'oauth' }])],
      ['only the admin OAuth client secret', shared([{ slot: 'OAUTH_CLIENT_SECRET', kind: 'api-key', headerName: 'x-s' }])],
    ])('is not asked about where there is none to check: %s', async (_label, connector) => {
      const h = await setup({ connectors: [connector], vault: 'throws' });
      expect((await h.call('help-desk')).status).toBe('requested');
      expect(h.asks['has']).toBeUndefined();
    });

    it("someone who can't add it anyway is told who can, and the vault is not asked", async () => {
      const h = await setup({ connectors: [shared(ONE)], allowed: false, missingRefs: ['account:help-desk'] });
      expect((await h.call('help-desk')).message).toContain('Dana can add Help desk to Fern.');
      expect(h.asks['has']).toBeUndefined();
    });
  });

  it('never gives the model or the card hosts, slots or notes', async () => {
    const h = await setup({ connectors: [{ ...HELPDESK, credentials: [{ slot: 'API_KEY', kind: 'api-key' }] }] });
    const out = await h.call('help-desk');
    const miss = await h.call('nope');
    const seen = JSON.stringify([out, miss, h.cards]);
    expect(seen).not.toMatch(/secret-host|API_KEY|secret note|personal/);
  });

  it('already effective on the agent: no card', async () => {
    const h = await setup({ effective: ['help-desk'] });
    const out = await h.call('help-desk');
    expect(out.status).toBe('already-added');
    expect(out.connectorId).toBe('help-desk');
    // Its tools don't come with the next message while somebody still has to sign in.
    expect(out.message).toMatch(/somebody has to sign in to it first, tell the user that\. Otherwise/);
    expect(h.cards).toEqual([]);
  });

  it('cannot change the agent: no card, and the message names the owner', async () => {
    const h = await setup({ allowed: false });
    const out = await h.call('help-desk');
    expect(out.status).toBe('not-allowed');
    expect(out.message).toContain('Dana can add Help desk to Fern.');
    expect(out.message).not.toContain('example.com');
    expect(h.asks['get-user']).toEqual([{ userId: 'usr_dana' }]);
    expect(h.cards).toEqual([]);
  });

  it('not allowed and the owner has no name: says "the agent\'s owner"', async () => {
    const h = await setup({ allowed: false, ownerName: null });
    const out = await h.call('help-desk');
    expect(out.message).toContain("the agent's owner can add Help desk to Fern.");
  });

  it("not allowed on a team agent: says an admin of its team, and looks nobody up", async () => {
    const h = await setup({ allowed: false, agent: { ownerType: 'team', ownerId: 'team_1' } });
    const out = await h.call('help-desk');
    expect(out.message).toContain("an admin of this agent's team can add Help desk to Fern.");
    expect(h.asks['get-user']).toBeUndefined();
  });

  it('cleans outside names before the model or the card sees them', async () => {
    const dirty = { id: 'help-desk', name: `Help‮\ndesk${'x'.repeat(100)}` };
    const h = await setup({ connectors: [dirty], allowed: false, ownerName: 'Da\nna​' });
    const refused = await h.call('help-desk');
    const miss = await h.call('nope');
    const name = (miss.available as { name: string }[])[0]!.name;
    expect(name.startsWith('Help desk')).toBe(true);
    expect([...name]).toHaveLength(60);
    expect(refused.message).toContain(`Da na can add ${name} to Fern.`);
  });

  it('unknown id: not-found, no card, at most 50 visible connectors, id and name only', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, name: `Conn ${String(i).padStart(2, '0')}` }));
    const h = await setup({ connectors: many });
    const out = await h.call('nope');
    expect(out.status).toBe('not-found');
    expect(out.connectorId).toBe('nope');
    const available = out.available as unknown[];
    expect(available).toHaveLength(50);
    expect(available[0]).toEqual({ id: 'c0', name: 'Conn 00' });
    expect(out.message).toContain('only the first 50 are listed');
    expect(h.cards).toEqual([]);
  });

  it('a list that is whole does not claim to be cut', async () => {
    const h = await setup({
      connectors: Array.from({ length: 50 }, (_, i) => ({ id: `c${i}`, name: `Conn ${i}` })),
    });
    const out = await h.call('nope');
    expect(out.available).toHaveLength(50);
    expect(out.message).not.toContain('only the first');
  });

  it("not-found says how to ask for one the company doesn't have", async () => {
    const h = await setup();
    const out = await h.call('nope');
    expect(out.message).toContain('connector_propose');
    expect(out.message).toContain('an admin');
  });

  it("the tool description does not promise that every listed connector can still be added", () => {
    expect(REQUEST_CONNECTOR_DESCRIPTOR.description).not.toContain('can be added');
  });

  it('a connector deleted during the call: not-found, no card, and its id is not offered again', async () => {
    const h = await setup({
      connectors: [HELPDESK, { id: 'mail', name: 'Mail' }],
      deletedMeanwhile: ['help-desk'],
    });
    const out = await h.call('help-desk');
    expect(out.status).toBe('not-found');
    expect(out.available).toEqual([{ id: 'mail', name: 'Mail' }]);
    expect(h.cards).toEqual([]);
  });

  it('a failed connector read is a tool error, not a not-found', async () => {
    const h = await setup({ getFails: true });
    await expect(h.call('help-desk')).rejects.toMatchObject({ code: 'unknown' });
    expect(h.cards).toEqual([]);
  });

  it('a name passed where an id belongs still gets the list to choose from', async () => {
    const h = await setup();
    const out = await h.call('Help desk');
    expect(out.status).toBe('not-found');
    expect(out.available).toEqual([{ id: 'help-desk', name: 'Help desk' }]);
  });

  // Both runners show a step as failed when the answer has `ok: false` and a message (`isToolRefusal` in @ax/ipc-protocol).
  it.each<[string, Parameters<typeof setup>[0], boolean]>([
    ['requested', {}, false],
    ['already-added', { effective: ['help-desk'] }, false],
    ['not-allowed', { allowed: false }, true],
    ['not-found', { connectors: [] }, true],
  ])('%s: a refusal only when nobody was asked and it is not there yet', async (status, opts, isRefusal) => {
    const h = await setup(opts);
    const out = await h.call('help-desk');
    expect(out).toMatchObject({ status, message: expect.any(String) });
    expect('ok' in out).toBe(isRefusal);
    if (isRefusal) expect(out.ok).toBe(false);
  });

  it('refuses an empty connectorId', async () => {
    const h = await setup();
    await expect(h.call('  ')).rejects.toMatchObject({ code: 'invalid-payload' });
    await expect(h.call(7)).rejects.toMatchObject({ code: 'invalid-payload' });
  });

  it.each(['external', 'unrecognized'] as const)(
    "an outsider's turn (%s) is refused with a fixed sentence and reads nothing",
    async (source) => {
      const h = await setup();
      const outsider = makeAgentContext({ sessionId: 's', agentId: 'agt', userId: 'usr', source: source as 'external' });
      for (const id of ['help-desk', 'nope']) {
        expect(await h.call(id, outsider)).toEqual({
          ok: false,
          status: 'not-allowed',
          connectorId: id,
          message: CONNECTOR_OUTSIDER_MESSAGE,
        });
      }
      expect(h.cards).toEqual([]);
      expect(h.asks).toEqual({});
    },
  );

  it('fails as a tool error, not an answer, when the connector hooks are absent', async () => {
    const bus = new HookBus();
    bus.registerService('tool:register', 'disp', async () => ({ ok: true }));
    await createSkillBrokerPlugin().init({ bus, config: {} });
    await expect(
      bus.call('tool:execute:request_connector', ctx, { input: { connectorId: 'help-desk' } }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});
