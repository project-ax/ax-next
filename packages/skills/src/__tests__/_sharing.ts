import { expect } from 'vitest';
import type { ServiceHandler } from '@ax/core';
import type { BundleFile, SharePreview, ShareRefusal, ShareRequest, SkillDetail, SkillPageData, SkillsOpenOutput } from '../types.js';
import type { Answer } from './_fake-web.js';
import { useOffers, type BootOptions, type Fixture } from './_skill-offers.js';

// Noor and Dana share skills, and Ada and Sam are admins. Everything goes through
// the routes, as the pages do. What the sharing*.test.ts files share.

export interface Given {
  title?: string;
  description?: string;
  steps?: string;
  /** More lines of its frontmatter. */
  extra?: string;
  files?: BundleFile[];
}

export interface Sharing extends Fixture {
  /** Names, by user id. Take one out and that person is gone. */
  people: Map<string, string>;
  /** A skill of this person's own, written straight into the table. */
  give(who: string, id: string, skill?: Given): Promise<void>;
  /** GET /api/skills/:id */
  page(who: string, id: string): Promise<SkillPageData>;
  /** GET /api/skills/:id/share */
  preview(who: string | null, id: string): Promise<Answer<SharePreview>>;
  /** What the page sends: the versions it shows. Or `body`. */
  share(who: string | null, id: string, body?: unknown): Promise<Answer>;
  /** {@link share}, which must put it before an admin. Gives the request's id. */
  asked(who: string, id: string): Promise<string>;
  /** {@link asked}, and an admin's yes. */
  shared(who: string, id: string): Promise<void>;
  stop(who: string | null, id: string, onlyRequest?: 'only'): Promise<Answer>;
  remove(who: string, id: string, sharing?: string): Promise<Answer>;
  /** PUT /api/skills/:id, from the page as it is now. */
  edit(who: string, id: string, changes: Partial<Pick<SkillPageData, 'title' | 'description' | 'steps'>>, anyway?: 'unsafe' | 'unchecked'): Promise<Answer>;
  /** PUT /admin/skills/:id, from the editor as it opens now, whatever the check makes of it. */
  adminEdit(who: string, id: string, steps: string, files?: BundleFile[]): Promise<Answer>;
  requests(who?: string): Promise<ShareRequest[]>;
  /** An admin's answer to a request, as they were shown it. */
  answers(who: string | null, request: string | ShareRequest, answer: 'yes' | 'no'): Promise<Answer>;
  refusals(who: string): Promise<ShareRefusal[]>;
  /** What a turn of this person gets to read, or null when it has no such skill. */
  reads(who: string, title: string): Promise<{ manifest: string; steps: string; files: BundleFile[] } | null>;
}

export function useSharing(): { boot(options?: BootOptions): Promise<Sharing>; connectionString(): string } {
  const { boot, connectionString } = useOffers();
  return {
    connectionString,
    async boot({ services = {}, plugins = [], ...options } = {}) {
      const people = new Map([['noor', 'Noor'], ['dana', 'Dana'], ['ada', 'Ada'], ['sam', 'Sam']]);
      const getUser: ServiceHandler = async (_ctx, input) => {
        const { userId } = input as { userId: string };
        return people.has(userId) ? { id: userId, displayName: people.get(userId), isAdmin: f.admins.has(userId) } : null;
      };
      // A scanner that has nothing to say, where the test doesn't bring one.
      const scan: ServiceHandler = async () => ({ verdict: 'clean' });
      const f: Fixture = await boot({
        ...options,
        plugins,
        services: { 'auth:get-user': getUser, ...(plugins.length === 0 ? { 'skills:scan': scan } : {}), ...services },
      });
      f.admins.add('ada').add('sam');

      const at = (id: string, more = '') => `/api/skills/${encodeURIComponent(id)}${more}`;
      const page: Sharing['page'] = async (who, id) => (await f.web(who, 'GET', at(id))).body as SkillPageData;
      const requests: Sharing['requests'] = async (who = 'ada') => {
        const { status, body } = await f.web(who, 'GET', '/api/skill-share-requests');
        expect(status).toBe(200);
        return (body as { requests: ShareRequest[] }).requests;
      };
      const preview = async (who: string | null, id: string) => (await f.web(who, 'GET', at(id, '/share'))) as Answer<SharePreview>;
      const share: Sharing['share'] = async (who, id, body) => {
        if (body !== undefined) return f.web(who, 'POST', at(id, '/share'), body);
        const { status, body: shown } = await preview(who, id);
        const { revision, replacesVersion } = shown;
        return f.web(who, 'POST', at(id, '/share'), status === 200 ? { revision, replacesVersion } : {});
      };
      const answers: Sharing['answers'] = (who, request, answer) => {
        const { requestId, replacesVersion } = typeof request === 'string' ? { requestId: request, replacesVersion: null } : request;
        return f.web(who, 'POST', `/api/skill-share-requests/${encodeURIComponent(requestId)}`, {
          answer,
          ...(answer === 'yes' ? { replacesVersion } : {}),
        });
      };
      const asked: Sharing['asked'] = async (who, id) => {
        expect(await share(who, id)).toEqual({ status: 200, body: { status: 'waiting' } });
        const { rows } = await waiting(f, who, id);
        expect(rows).toHaveLength(1);
        return rows[0]!;
      };

      return {
        ...f,
        people,
        give: async (who, id, { title = 'Ticket triage', description = 'Sort new tickets.', steps = `Steps for ${id}\n`, extra = '', files } = {}) =>
          f.personal.upsert({
            ownerUserId: who,
            id,
            description,
            manifestYaml: `name: ${id}\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\nversion: 4\n${extra}`,
            bodyMd: steps,
            version: 4,
            ...(files === undefined ? {} : { files }),
          }),
        page,
        preview,
        share,
        async adminEdit(who, id, steps, files) {
          const { body } = await f.web(who, 'GET', `/admin/skills/${encodeURIComponent(id)}`);
          const { manifestYaml, revision } = body as SkillDetail;
          return f.web(who, 'PUT', `/admin/skills/${encodeURIComponent(id)}`, {
            skillMd: `---\n${manifestYaml.trimEnd()}\n---\n${steps}`,
            revision,
            anyway: 'unsafe',
            ...(files === undefined ? {} : { files }),
          });
        },
        asked,
        async shared(who, id) {
          const requestId = await asked(who, id);
          const request = (await requests()).find((r) => r.requestId === requestId)!;
          expect(await answers('ada', request, 'yes')).toEqual({ status: 200, body: { status: 'shared' } });
        },
        stop: (who, id, onlyRequest) => f.web(who, 'DELETE', at(id, `/share${onlyRequest === undefined ? '' : '?only=request'}`)),
        remove: async (who, id, sharing) =>
          f.web(who, 'DELETE', at(id, `?sharing=${sharing ?? (await page(who, id)).sharing}`)),
        async edit(who, id, changes, anyway) {
          const { title, description, steps, revision } = { ...(await page(who, id)), ...changes };
          return f.web(who, 'PUT', at(id), { title, description, steps, revision, ...(anyway === undefined ? {} : { anyway }) });
        },
        requests,
        answers,
        refusals: async (who) =>
          ((await f.web(who, 'GET', '/api/skill-share-refusals')).body as { refusals: ShareRefusal[] }).refusals,
        async reads(who, title) {
          const skill = (await f.forTurn(who)).find((s) => s.title === title);
          if (skill === undefined) return null;
          const { files } = await f.h.bus.call<unknown, SkillsOpenOutput>('skills:open', f.h.ctx(), { userId: who, outsider: false, id: skill.id });
          const [main, ...rest] = files;
          const [, manifest, steps] = /^---\n([^]*?\n)---\n([^]*)$/.exec(main!.contents)!;
          return { manifest: manifest!, steps: steps!, files: rest };
        },
      };
    },
  };
}

/** The ids of this person's requests about this skill that wait, straight from the table. */
async function waiting(f: Fixture, who: string, id: string): Promise<{ rows: string[] }> {
  const rows = await f.db
    .selectFrom('skills_v1_share_requests')
    .select('request_id')
    .where('author_user_id', '=', who)
    .where('skill_id', '=', id)
    .where('status', '=', 'waiting')
    .execute();
  return { rows: rows.map((r) => r.request_id) };
}

/** A request in the queue AX had before, as it was left there. */
export async function askedLongAgo(
  f: Fixture,
  who: string,
  id: string,
  { title = 'Ticket triage', description = 'Sort new tickets.', steps = 'The old steps.\n', extra = '' }: Given = {},
): Promise<string> {
  const requestId = `0000000${(count += 1)}-0000-4000-8000-000000000000`.slice(-36);
  await f.db
    .insertInto('skills_v1_catalog_requests')
    .values({
      request_id: requestId,
      kind: 'share',
      skill_id: id,
      requested_by_user_id: who,
      source_owner_user_id: who,
      status: 'pending',
      description: 'What the old page asked for.',
      manifest_yaml: `name: ${id}\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\nversion: 1\n${extra}`,
      body_md: steps,
      bundle_tree_sha: null,
      created_at: new Date('2026-06-01'),
      updated_at: new Date('2026-06-01'),
      decided_at: null,
      decided_by_user_id: null,
    })
    .execute();
  return requestId;
}
let count = 0;
