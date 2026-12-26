import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { expect, it } from 'vitest';
import { useWholePreset } from './whole-preset.js';

// The SQL of GKE.md "4j. Upgrading to shared skills", as the runbook's pod runs it: the
// real file through psql, on tables the whole preset made, in the shape they have before
// that release.

const { boot } = useWholePreset();
const LOOK = readFileSync(new URL('../../sql/before-shared-skills.sql', import.meta.url), 'utf8');

/** Undoes what the release adds to the tables it looks at. */
const BEFORE_THE_RELEASE = `
  DROP TABLE agents_v1_moves, skills_v1_offers, skills_v1_share_requests;
  ALTER TABLE skills_v1_user_skills DROP COLUMN renamed_from;
  ALTER TABLE skills_v1_skills DROP COLUMN author_user_id, DROP COLUMN author_skill_id;
`;

async function contents(db: pg.Client): Promise<Record<string, unknown>> {
  const { rows } = await db.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`,
  );
  const all: Record<string, unknown> = {};
  for (const { name } of rows) {
    all[name] = (await db.query(`SELECT to_jsonb(t)::text AS row FROM "${name}" t ORDER BY 1`)).rows;
  }
  return all;
}

/** A section's rows, as cells. */
const rowsOf = (output: string, section: number): string[][] =>
  output
    .split(/^== /m)
    .find((part) => part.startsWith(`${section}. `))!
    .split('\n')
    .slice(3)
    .filter((line) => line.includes('|'))
    .map((line) => line.split('|').map((cell) => cell.trim()));

it('shows what the preview leaves to it, says nothing of what a skill says, and changes nothing', { timeout: 120_000 }, async () => {
  const { db, person, stop, psql } = await boot();
  const dana = await person('dana');
  const bo = await person('bo');
  const [fern, juniper, quiet] = [await dana.agent('Fern', 'aisdk'), await dana.agent('Juniper', 'aisdk'), await bo.agent('Quiet', 'aisdk')];
  await stop();
  await db.query(BEFORE_THE_RELEASE);

  const channel = (agent: string, id: string, by: string) =>
    db.query(
      `INSERT INTO channel_slack_v1_channels (install_id, channel_id, agent_id, connected_by_user_id, channel_name) VALUES ('i', $2, $1, $3, $2)`,
      [agent, id, by],
    );
  const thread = (agent: string, id: string, external: boolean) =>
    db.query(
      `INSERT INTO channel_slack_v1_threads (conversation_id, install_id, channel_id, agent_id, external) VALUES ($2 || $3, 'i', $2, $1, $3::boolean)`,
      [agent, id, external],
    );
  const skill = (owner: string, id: string, everywhere = false) =>
    db.query(
      `INSERT INTO skills_v1_user_skills (owner_user_id, skill_id, description, manifest_yaml, body_md, default_attached)
       VALUES ($1, $2, 'SECRET', 'SECRET', 'SECRET', $3)`,
      [owner, id, everywhere],
    );
  const draft = (owner: string, agent: string, id: string, status: string) =>
    db.query(
      `INSERT INTO skills_v1_authored (owner_user_id, agent_id, skill_id, description, manifest_yaml, body_md, status)
       VALUES ($1, $2, $3, 'SECRET', 'SECRET', 'SECRET', $4)`,
      [owner, agent, id, status],
    );

  // Fern answers people from outside as Dana, who has a skill there in every way there is.
  await channel(fern.id, 'help', 'dana');
  await thread(fern.id, 'help', false);
  await thread(fern.id, 'help', true);
  await draft('dana', fern.id, 'a-draft', 'active');
  await draft('dana', fern.id, 'moved-already', 'adopted');
  await skill('dana', 'b-attached');
  await db.query(`INSERT INTO skills_v1_user_attachments (owner_user_id, agent_id, skill_id) VALUES ('dana', $1, 'b-attached')`, [fern.id]);
  await skill('dana', 'c-on-the-agent');
  await db.query(`UPDATE agents_v1_agents SET skill_attachments = '[{"skillId":"c-on-the-agent"}]' WHERE agent_id = $1`, [fern.id]);
  await skill('dana', 'd-everywhere', true);
  await skill('dana', 'nowhere');
  // Somebody else's skill there isn't what an answer to an outsider had.
  await draft('bo', fern.id, 'bos', 'active');
  // Bo's own bot only ever answered people who can use it. Juniper is in no channel.
  await channel(quiet.id, 'team', 'bo');
  await thread(quiet.id, 'team', false);
  await skill('bo', 'bos-everywhere', true);
  await draft('dana', juniper.id, 'not-in-slack', 'active');
  // From somewhere else, and nobody has said yes to it yet.
  await draft('dana', juniper.id, 'waiting', 'pending');
  await draft('bo', quiet.id, 'stopped', 'quarantined');

  const company = (id: string, everywhere: boolean) =>
    db.query(
      `INSERT INTO skills_v1_skills (skill_id, description, manifest_yaml, body_md, default_attached) VALUES ($1, 'SECRET', 'SECRET', 'SECRET', $2)`,
      [id, everywhere],
    );
  await company('for-three', false);
  await company('for-nobody', false);
  await company('for-all', true);
  // Dana has one of her own with this id, and that is the one she turned on.
  await company('b-attached', false);
  await db.query(
    `UPDATE agents_v1_agents SET skill_attachments = skill_attachments || '[{"skillId":"for-three"}]' WHERE agent_id = ANY($1)`,
    [[fern.id, quiet.id]],
  );
  // On Juniper Dana turned it on herself.
  await db.query(`INSERT INTO skills_v1_user_attachments (owner_user_id, agent_id, skill_id) VALUES ('dana', $1, 'for-three')`, [juniper.id]);
  await db.query(`INSERT INTO skills_v1_user_attachments (owner_user_id, agent_id, skill_id) VALUES ('dana', $1, 'for-three')`, [fern.id]);

  const request = (id: string, kind: string, status: string) =>
    db.query(
      `INSERT INTO skills_v1_catalog_requests (request_id, kind, skill_id, requested_by_user_id, source_owner_user_id, status, description, body_md)
       VALUES ($1, $2, 'skill-' || $1, 'dana', 'dana', $3, 'SECRET', 'SECRET')`,
      [id, kind, status],
    );
  await request('waits', 'share', 'pending');
  await request('answered', 'share', 'admitted');
  await request('no-skill', 'cold-start', 'pending');

  // The heartbeat, as an admin's save left it for two agents. One of them has it off.
  const { rows: defaults } = await db.query<{ id: string }>(`SELECT default_routine_id AS id FROM default_routines_v1 WHERE name = 'heartbeat'`);
  const heartbeat = defaults[0]!.id;
  await db.query(`DELETE FROM routines_v1_definitions`);
  await db.query(`UPDATE default_routines_v1 SET enabled = true, updated_at = '2026-12-01T10:00:00.123456Z'`);
  const copyOf = (agent: string, at: string) =>
    db.query(
      `INSERT INTO routines_v1_definitions
         (agent_id, routine_id, owner_user_id, name, description, spec_hash, schedule_spec, silence_max, conversation, prompt_body,
          definition_id, definition_updated_at, revision, enabled, last_run_at)
       SELECT $1, 'default:' || default_routine_id, 'dana', name, description, spec_hash, trigger_spec, silence_max, conversation, prompt_body,
              default_routine_id, $2, 'rev_' || $1, true, '2026-11-30T08:00:00Z'
         FROM default_routines_v1 WHERE default_routine_id = $3`,
      [agent, at, heartbeat],
    );
  await copyOf(fern.id, '2026-12-01T10:00:00.123Z');
  await copyOf(juniper.id, '2026-12-01T10:00:00.123Z');
  await db.query(
    `INSERT INTO agent_default_routine_overrides_v1 (agent_id, default_routine_id, owner_user_id, enabled) VALUES ($1, $2, 'dana', false)`,
    [juniper.id, heartbeat],
  );
  await copyOf(quiet.id, '2026-12-01T10:00:00.123456Z');

  const before = await contents(db);
  const { exitCode, output } = await psql(LOOK);
  expect(exitCode, output).toBe(0);
  expect(output.trimEnd().endsWith('ROLLBACK'), output).toBe(true);
  expect(await contents(db)).toEqual(before);
  expect(output).not.toContain('SECRET');

  expect(rowsOf(output, 1)).toEqual([
    ['b-attached', 'f', '0'],
    ['for-nobody', 'f', '0'],
    ['for-three', 'f', '3'],
    ['for-all', 't', '0'],
  ]);
  expect(rowsOf(output, 2)).toEqual([
    ...['a-draft', 'b-attached', 'c-on-the-agent', 'd-everywhere'].map((id) => [fern.id, 'Fern', 'dana', id, 't']),
    [quiet.id, 'Quiet', 'bo', 'bos-everywhere', 'f'],
  ]);
  expect(rowsOf(output, 3)).toEqual([['waits', 'dana', 'skill-waits', expect.any(String)]]);
  expect(rowsOf(output, 4)).toEqual([['heartbeat', expect.any(String), '1', expect.stringContaining('2026-11-30 08:00:00')]]);
  expect(rowsOf(output, 5)).toEqual([['dana', juniper.id, 'Juniper', 'waiting']]);

  // Whatever somebody adds to the file, the session can't write.
  const write = await psql(LOOK.replace('ROLLBACK;', `UPDATE skills_v1_user_skills SET body_md = 'x';`));
  expect(write.exitCode).not.toBe(0);
  expect(write.output).toContain('cannot execute UPDATE in a read-only transaction');
  const later = await psql(`${LOOK}\nUPDATE skills_v1_user_skills SET body_md = 'x';`);
  expect(later.exitCode).not.toBe(0);
  expect(await contents(db)).toEqual(before);
});
