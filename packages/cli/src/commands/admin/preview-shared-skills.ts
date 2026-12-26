// ax-next admin preview-shared-skills
//
// Lists what the one-time move to shared skills will do to a database, before a
// release that has the move starts on it. `deploy/GKE.md` says when to run it.
//
// It can't change anything:
//   - Everything runs in one READ ONLY transaction, and it stops unless Postgres
//     itself says that this is one.
//   - No plugin is started, so no migration runs and no hook that writes exists.
//     The two hooks the plan asks are answered here, with the plugins' own reads.
//   - It gets one connection from DATABASE_URL, and never prints that, nor an
//     error's message, which could quote it.
//
// The list is worked out by the move's own code in @ax/agents and @ax/skills, so
// it can't disagree with it. It has names and ids, never what a skill says.
//
// Goes when the move does.

import { bootstrap, createLogger, faultLogFields, HookBus, makeAgentContext } from '@ax/core';
import { previewSharedSkillsMove, type SharedSkillsMovePreview } from '@ax/agents';
import { createConnectorStore, resolveConnector, type ConnectorDatabase, type ResolveInput } from '@ax/connectors';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import { previewMoveToShared, type MovePreview, type SkillsMoveToSharedInput } from '@ax/skills';
import type { Kysely } from 'kysely';

const NAME = 'admin preview-shared-skills';

const USAGE = `usage: ax-next ${NAME}

Lists what the one-time move to shared skills will do to this database: which
connectors each agent gets, which are left out and why, and what becomes of the
skills agents wrote. It only reads. Run it before the release that has the move.

env:
  DATABASE_URL    required. Postgres connection string.
                  Format: postgres://user:pass@host:port/db`;

/** Why a connector is left out, by the code the move logs. */
const REASONS: Record<string, string> = {
  excluded: 'someone took it off this agent before',
  'others-use-agent': "only the owner's own skills name it, and other people use the agent",
  'another-person': "only the skills of someone who isn't the owner name it",
  'needs-sign-in': 'someone has to add it and sign in',
  'needs-key': 'someone has to add it and enter a key',
  'connector-gone': "the agent's owner has no such connector",
  'connector-corrupt': "the connector's row can't be read",
  'attachment-cap': 'the agent has as many connectors as it can have',
};

export interface PreviewSharedSkillsOptions {
  /** argv slice starting AFTER the `preview-shared-skills` verb. */
  argv: string[];
  /** Defaults to `process.env`. Tests pass an explicit map. */
  env?: NodeJS.ProcessEnv;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

export async function runAdminPreviewSharedSkillsCommand(opts: PreviewSharedSkillsOptions): Promise<number> {
  const out = opts.stdout ?? ((line: string) => process.stdout.write(line + '\n'));
  const err = opts.stderr ?? ((line: string) => process.stderr.write(line + '\n'));
  const [arg] = opts.argv;
  if (arg === '--help' || arg === '-h') {
    out(USAGE);
    return 0;
  }
  if (arg !== undefined) {
    err(`${NAME}: unknown argument: ${arg}`);
    err(USAGE);
    return 2;
  }
  const connectionString = (opts.env ?? process.env).DATABASE_URL?.trim() ?? '';
  if (connectionString === '') {
    err(`${NAME}: DATABASE_URL is unset. Set it to your postgres connection string and try again.`);
    return 2;
  }

  try {
    const lines = await readOnly(connectionString, preview);
    for (const line of lines) out(shown(line));
    return 0;
  } catch (e) {
    const { code } = faultLogFields(e);
    err(`${NAME}: it couldn't read the database (${String(code ?? 'no code')}). Nothing was changed.`);
    if (code === '42P01' || code === '42703') {
      err("It lacks a table or a column that AX has had since long before this release. Is this AX's database?");
    }
    return 1;
  }
}

/** Run `read` in a transaction that Postgres refuses every write in. */
async function readOnly<T>(connectionString: string, read: (db: Kysely<unknown>) => Promise<T>): Promise<T> {
  const bus = new HookBus();
  const logger = createLogger({ reqId: 'cli', writer: () => {} });
  const handle = await bootstrap({
    bus,
    plugins: [createDatabasePostgresPlugin({ connectionString, poolMax: 1, logger })],
    config: {},
  });
  try {
    const { db } = await bus.call<unknown, { db: Kysely<unknown> }>(
      'database:get-instance',
      makeAgentContext({ sessionId: 'cli', agentId: '@ax/cli', userId: 'system', logger }),
      {},
    );
    return await db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (trx) => {
        const { readOnly } = await trx
          .selectNoFrom((eb) => eb.fn<string>('current_setting', [eb.val('transaction_read_only')]).as('readOnly'))
          .executeTakeFirstOrThrow();
        if (readOnly !== 'on') throw new Error('not a read-only transaction');
        return read(trx);
      });
  } finally {
    await handle.shutdown();
  }
}

/** The whole list. Everything is read before the first line is printed. */
async function preview(db: Kysely<unknown>): Promise<string[]> {
  let skills: MovePreview | undefined;
  const bus = new HookBus();
  bus.registerService<SkillsMoveToSharedInput, unknown>('skills:move-to-shared', '@ax/cli', async (_ctx, input) => {
    if (input.planOnly !== true) throw new Error('this only plans');
    skills = await previewMoveToShared(db, input.agents);
    return { ...skills, skillsMoved: 0, skipped: 0, failed: 0 };
  });
  bus.registerService<ResolveInput, unknown>('connectors:resolve', '@ax/cli', (_ctx, input) =>
    resolveConnector(createConnectorStore(db as Kysely<ConnectorDatabase>), input),
  );
  const agents = await previewSharedSkillsMove(db, bus);

  const head = ['The one-time move to shared skills', 'This command only reads. Nothing was changed.', ''];
  if (agents.state !== 'new') {
    return [
      ...head,
      agents.state === 'done'
        ? 'The move has already happened on this database. There is nothing left for it to do.'
        : "The move has begun on this database and isn't finished. Its plan is saved, and the server works through it.",
      'The server log says what it did: look for agents_shared_skills_move_ and skills_move_.',
    ];
  }
  return [
    ...head,
    agents.releaseStarted
      ? "A release with this move has started on this database, but the move hasn't begun. Its next try does what's below."
      : "No release with this move has started on this database yet. Its first start does what's below.",
    '',
    ...aboutConnectors(agents),
    '',
    ...aboutSkills(skills!),
  ];
}

function aboutConnectors({ agents, unreadable }: Extract<SharedSkillsMovePreview, { state: 'new' }>): string[] {
  const lines = [
    'CONNECTORS',
    'A skill brings no connectors any more. So an agent gets the ones it had only through a skill as its own.',
    'A draft is a skill the agent wrote by itself.',
    '',
  ];
  for (const agent of agents) {
    if (agent.adds.length + agent.leavesOut.length === 0) continue;
    const owner = agent.ownerUserId === null ? "a team's" : `owner ${agent.ownerUserId}`;
    lines.push(
      `${agent.displayName} (${agent.agentId}, ${owner})`,
      ...agent.adds.map((a) => `  adds        ${a.connectorId}${a.onlyFromDraft ? '  only a draft names it' : ''}`),
      ...agent.leavesOut.map((l) => `  leaves out  ${l.connectorId}  (${l.reason})`),
      '',
    );
  }
  const adds = agents.flatMap((a) => a.adds);
  const leavesOut = agents.flatMap((a) => a.leavesOut);
  const fromDrafts = adds.filter((a) => a.onlyFromDraft).length;
  lines.push(
    `Agents read: ${agents.length}. Connectors to add: ${adds.length}, of which only a draft names ${fromDrafts}. Left out: ${leavesOut.length}.`,
    ...[...new Set(leavesOut.map((l) => l.reason))].sort().map((r) => `  ${r}: ${REASONS[r] ?? 'see the move in @ax/agents'}`),
  );
  if (unreadable.length > 0) {
    lines.push(
      '',
      "THESE AGENTS CAN'T BE READ. The move passes them by for good, so they lose the connectors they had",
      'only through a skill. Repair their rows before the release:',
      ...unreadable.map((id) => `  ${id}`),
    );
  }
  return lines;
}

function aboutSkills({ drafts, renames, skipped, stopped }: MovePreview): string[] {
  const whose = (ownerUserId: string | null) => ownerUserId ?? 'the company';
  const lines = [
    ...drafts.map((d) => {
      const becomes = d.hadAlready ? 'is the same as' : 'becomes';
      return `  ${d.ownerUserId}: ${d.skillId} of agent ${d.agentId} ${becomes} their ${d.newSkillId}`;
    }),
    ...renames.map((r) => `  ${whose(r.ownerUserId)}: ${r.skillId} gets the id ${r.newSkillId}, because AX keeps the old one`),
    ...skipped.map((s) => {
      const where = s.agentId === undefined ? '' : ` of agent ${s.agentId}`;
      return `  ${whose(s.ownerUserId)}: ${s.skillId}${where} can't be read, and stays as it is  (${s.code})`;
    }),
  ];
  const hadAlready = drafts.filter((d) => d.hadAlready).length;
  return [
    'SKILLS',
    'A draft becomes a skill of the person the agent was working for.',
    '',
    ...lines,
    ...(lines.length === 0 ? [] : ['']),
    `Drafts to move: ${drafts.length}, of which their person has ${hadAlready} already. New ids: ${renames.length}. Can't be read: ${skipped.length}.`,
    `Stopped by the safety check, and left behind: ${stopped}.`,
  ];
}

/** Nothing in a stored name or id may steer a terminal, or change how a line reads. */
const shown = (line: string): string => line.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '');
