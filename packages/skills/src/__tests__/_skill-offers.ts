import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  createTestHarness,
  startTestContainer,
  stopPostgresContainer,
  type TestHarness,
} from '@ax/test-harness';
import { createDatabasePostgresPlugin } from '@ax/database-postgres';
import type { AgentContext, Plugin, ServiceHandler } from '@ax/core';
import type { Kysely } from 'kysely';
import { createBlobBundleStore } from '../blob-bundle-store.js';
import type { SkillsDatabase } from '../migrations.js';
import { createSkillsPlugin } from '../plugin.js';
import type {
  BundleFile,
  Offer,
  OfferRefusal,
  SkillsAnswerOfferInput,
  SkillsAnswerOfferOutput,
  SkillsForTurnInput,
  SkillsForTurnOutput,
  SkillsOffersOutput,
  SkillsOpenInput,
  SkillsOpenOutput,
  SkillsProposeInput,
  SkillsProposeOutput,
} from '../types.js';
import { blobStoreFakeServices } from './_blob-fake.js';
import { createFakeWeb, type Answer } from './_fake-web.js';
import { companySkills, type CompanySkills } from './_company-skills.js';
import { personSkills, type PersonSkills } from './_person-skills.js';

// An agent offers a skill (`skills:propose`), and its person reads it (GET /api/skill-offers)
// and answers (POST /api/skill-offers/:id). This is what the skill-offers*.test.ts files share.

export type Turn = Partial<Pick<AgentContext, 'userId' | 'agentId' | 'sessionId' | 'source' | 'audience'>> & { conversationId?: string | null };
export type Propose = Partial<SkillsProposeInput> & { title?: string; description?: string; steps?: string };

export interface Fixture {
  h: TestHarness;
  db: Kysely<SkillsDatabase>;
  company: CompanySkills;
  personal: PersonSkills;
  /** What the agent does. Noor's agent, in one chat, unless `turn` says otherwise. */
  propose(draft?: Propose, turn?: Turn): Promise<SkillsProposeOutput>;
  /** {@link propose}, which must work. Gives the offer's id. */
  offered(draft?: Propose, turn?: Turn): Promise<string>;
  /** GET /api/skill-offers */
  offers(who?: string): Promise<Offer[]>;
  /** GET /api/skill-offers/:offerId/files */
  files(offerId: string, who?: string | null): Promise<Answer>;
  /** POST /api/skill-offers/:offerId, and what the rules said, read back from its answer. Throws for one that isn't there. */
  answer(offerId: string, answer: 'save' | 'no', more?: Pick<SkillsAnswerOfferInput, 'edit' | 'anyway'>, who?: string): Promise<SkillsAnswerOfferOutput>;
  /** The titles a turn of this person has. */
  titles(who?: string): Promise<string[]>;
  forTurn(who?: string): Promise<SkillsForTurnOutput['skills']>;
  open(id: string, who?: string): Promise<BundleFile[]>;
  web(who: string | null, method: string, path: string, body?: unknown): Promise<Answer>;
  /** Who is an admin, read at every request. Nobody, to begin with. */
  admins: Set<string>;
}

export interface BootOptions {
  allowUserInstalledSkills?: boolean;
  services?: Record<string, ServiceHandler>;
  plugins?: Plugin[];
}

const NOOR = { userId: 'noor', agentId: 'juniper' };

/** A Postgres for the file that calls this, emptied after each test. Call it once, at the top. */
export function useOffers(): { boot(options?: BootOptions): Promise<Fixture>; connectionString(): string } {
  let container: StartedPostgreSqlContainer;
  let connectionString: string;
  const harnesses: TestHarness[] = [];

  beforeAll(async () => {
    container = await startTestContainer(new PostgreSqlContainer('postgres:16-alpine'));
    connectionString = container.getConnectionUri();
  }, 120_000);

  afterEach(async () => {
    while (harnesses.length > 0) {
      const h = harnesses.pop()!;
      const { db } = await database(h);
      for (const table of [
        'skills_v1_skills',
        'skills_v1_user_skills',
        'skills_v1_authored',
        'skills_v1_offers',
        'skills_v1_share_requests',
        'skills_v1_catalog_requests',
      ] as const) {
        await db.deleteFrom(table).execute();
      }
      await h.close({ onError: () => {} });
    }
  });

  afterAll(async () => {
    if (container) await stopPostgresContainer(container);
  });

  async function boot({ allowUserInstalledSkills = true, services = {}, plugins = [] }: BootOptions = {}): Promise<Fixture> {
    const web = createFakeWeb();
    const h = await createTestHarness({
      services: { ...blobStoreFakeServices(), ...web.services, ...services },
      plugins: [
        createDatabasePostgresPlugin({ connectionString }),
        createSkillsPlugin({ allowUserInstalledSkills }),
        ...plugins,
      ],
    });
    harnesses.push(h);
    const { db } = await database(h);
    const files = createBlobBundleStore(h.bus, h.ctx());

    const propose: Fixture['propose'] = (
      { title = 'Compare quotes', description = 'Compare supplier quotes.', steps = '1. Read each quote.\n2. Make a table.\n', ...rest } = {},
      { conversationId = 'chat-1', ...turn } = {},
    ) => {
      const ctx = h.ctx({ ...NOOR, ...(conversationId === null ? {} : { conversationId }), ...turn });
      return h.bus.call<SkillsProposeInput, SkillsProposeOutput>('skills:propose', ctx, {
        manifestYaml: `title: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\n`,
        bodyMd: steps,
        files: [],
        asked: true,
        ...rest,
      });
    };
    const forTurn: Fixture['forTurn'] = async (who = 'noor') =>
      (await h.bus.call<SkillsForTurnInput, SkillsForTurnOutput>('skills:for-turn', h.ctx(), { userId: who, outsider: false })).skills;

    return {
      h,
      db,
      company: companySkills(db, files),
      personal: personSkills(db, files),
      propose,
      offered: async (draft, turn) => {
        const out = await propose(draft, turn);
        expect(out).toEqual({ status: 'offered', offerId: expect.any(String), next: expect.any(String) });
        return out.offerId!;
      },
      offers: async (who = 'noor') => {
        const { status, body } = await web.send(who, 'GET', '/api/skill-offers');
        expect(status).toBe(200);
        return (body as SkillsOffersOutput).offers;
      },
      files: (offerId, who = 'noor') => web.send(who, 'GET', `/api/skill-offers/${encodeURIComponent(offerId)}/files`),
      answer: async (offerId, answer, more = {}, who = 'noor') =>
        whatWasSaid(await web.send(who, 'POST', `/api/skill-offers/${encodeURIComponent(offerId)}`, { answer, ...more })),
      forTurn,
      titles: async (who) => (await forTurn(who)).map((s) => s.title),
      open: async (id, who = 'noor') =>
        (await h.bus.call<SkillsOpenInput, SkillsOpenOutput>('skills:open', h.ctx(), { userId: who, outsider: false, id })).files,
      web: web.send,
      admins: web.admins,
    };
  }

  return { boot, connectionString: () => connectionString };
}

function whatWasSaid({ status, body }: Answer): SkillsAnswerOfferOutput {
  if (status === 200) return body as SkillsAnswerOfferOutput;
  const { error, code } = body as { error: string; code?: OfferRefusal | 'already-answered' };
  if (status === 403) return { status: 'refused', code: 'forbidden' };
  if (code === undefined) throw Object.assign(new Error(`${status}: ${error}`), { code: error });
  return code === 'already-answered' ? { status: code } : { status: 'refused', code, reason: error };
}

const database = (h: TestHarness) =>
  h.bus.call<unknown, { db: Kysely<SkillsDatabase> }>('database:get-instance', h.ctx(), {});

export const mine = (id: string, title: string, extra = '', bodyMd = `Steps for ${id}\n`) => ({
  ownerUserId: 'noor',
  id,
  description: `About ${title}`,
  manifestYaml: `name: ${id}\ntitle: ${title}\ndescription: About ${title}\nversion: 4\n${extra}`,
  bodyMd,
  version: 4,
});

/** Everything the host logs while `run` runs. */
export async function logged(run: () => Promise<unknown>): Promise<string> {
  const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  try {
    await run();
    return out.mock.calls.map((c) => String(c[0])).join('');
  } finally {
    out.mockRestore();
  }
}

/** Make an offer look `days` old. */
export const age = (f: Fixture, offerId: string, days: number) =>
  f.db
    .updateTable('skills_v1_offers')
    .set({ created_at: new Date(Date.now() - days * 24 * 3600 * 1000) })
    .where('offer_id', '=', offerId)
    .execute();

export const NOT_THERE = { code: 'not-found' };
export const NOT_FOUND = { status: 404, body: { error: 'not-found' } };
