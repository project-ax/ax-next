-- What to look at before the release with shared skills, besides what
-- `ax-next admin preview-shared-skills` lists. Runbook: deploy/GKE.md, "4j. Upgrading to
-- shared skills".
--
--   psql -X -v ON_ERROR_STOP=1 -f before-shared-skills.sql
--
-- It CHANGES NOTHING. The whole session is read-only (default_transaction_read_only), and the
-- queries run in one READ ONLY transaction that is rolled back.
--
-- It prints ids, agents' names, counts and times: never what a skill says. The ids say who has
-- which skill, so keep the output out of tickets and chat.
--
-- For the schema of the release before. Afterwards it still runs, but says little.

SET default_transaction_read_only = on;
BEGIN TRANSACTION READ ONLY;

\echo '== 1. Company skills, which everyone''s agents will have'
WITH attached AS (
  SELECT g.agent_id, x ->> 'skillId' AS skill_id
    FROM agents_v1_agents g
   CROSS JOIN LATERAL jsonb_array_elements(
           CASE jsonb_typeof(g.skill_attachments) WHEN 'array' THEN g.skill_attachments ELSE '[]' END) x
  UNION
  -- By one person, for themselves. Where they have a skill of their own with that id, it is that one.
  SELECT a.agent_id, a.skill_id
    FROM skills_v1_user_attachments a
   WHERE NOT EXISTS (SELECT FROM skills_v1_user_skills u
                      WHERE u.owner_user_id = a.owner_user_id AND u.skill_id = a.skill_id)
)
SELECT s.skill_id, s.default_attached AS every_agent_has_it, count(a.agent_id) AS agents_it_is_attached_to
  FROM skills_v1_skills s
  LEFT JOIN attached a USING (skill_id)
 GROUP BY s.skill_id, s.default_attached
 ORDER BY s.default_attached, s.skill_id;

\echo '== 2. Bots in Slack channels that lose a private skill when someone from outside asks'
-- Somebody who can't use the agent is answered as the person who connected the bot
-- (`runs_as`), and had that person's own skills on this agent until now. The ways a turn got
-- them are the ones `had` in packages/skills/src/move-to-shared.ts goes through.
WITH bot AS (
  SELECT c.agent_id, c.connected_by_user_id AS runs_as,
         bool_or(EXISTS (
           SELECT FROM channel_slack_v1_threads t
            WHERE t.install_id = c.install_id AND t.channel_id = c.channel_id AND t.agent_id = c.agent_id AND t.external
         )) AS has_answered_outsiders
    FROM channel_slack_v1_channels c
   GROUP BY 1, 2
), own AS (
  SELECT agent_id, owner_user_id, skill_id FROM skills_v1_authored WHERE status = 'active'
  UNION
  SELECT a.agent_id, s.owner_user_id, s.skill_id
    FROM skills_v1_user_attachments a JOIN skills_v1_user_skills s USING (owner_user_id, skill_id)
  UNION
  SELECT g.agent_id, s.owner_user_id, s.skill_id
    FROM agents_v1_agents g
   CROSS JOIN LATERAL jsonb_array_elements(
           CASE jsonb_typeof(g.skill_attachments) WHEN 'array' THEN g.skill_attachments ELSE '[]' END) x
    JOIN skills_v1_user_skills s ON s.skill_id = x ->> 'skillId'
  UNION
  SELECT b.agent_id, s.owner_user_id, s.skill_id
    FROM bot b JOIN skills_v1_user_skills s ON s.owner_user_id = b.runs_as AND s.default_attached
)
SELECT b.agent_id, g.display_name AS agent, b.runs_as, o.skill_id, b.has_answered_outsiders
  FROM bot b
  JOIN own o ON o.agent_id = b.agent_id AND o.owner_user_id = b.runs_as
  JOIN agents_v1_agents g ON g.agent_id = b.agent_id
 ORDER BY b.has_answered_outsiders DESC, b.agent_id, o.skill_id;

\echo '== 3. Requests to share a skill that nobody has answered'
SELECT request_id, source_owner_user_id AS asked_by, skill_id, created_at AS asked_at
  FROM skills_v1_catalog_requests
 WHERE kind = 'share' AND status = 'pending'
 ORDER BY created_at;

\echo '== 4. Default routines that have stopped, and start again with the release'
-- The rule of `letGoOfStuckDefaults` in packages/routines/src/migrations.ts, for the agents that
-- have the routine on (`claimDue` in store.ts).
SELECT d.name, d.interval_seconds / 3600.0 AS every_hours, count(*) AS agents, max(r.last_run_at) AS last_ran
  FROM routines_v1_definitions r
  JOIN default_routines_v1 d ON d.default_routine_id = r.definition_id
 WHERE d.enabled AND r.enabled
   AND r.definition_updated_at < d.updated_at
   AND r.definition_updated_at >= d.updated_at - interval '2 milliseconds'
   AND NOT EXISTS (SELECT FROM agent_default_routine_overrides_v1 o
                    WHERE o.agent_id = r.agent_id AND o.default_routine_id = r.definition_id AND NOT o.enabled)
   AND NOT EXISTS (SELECT FROM routines_v1_definitions w
                    WHERE w.agent_id = r.agent_id AND w.definition_id IS NULL AND w.name = r.name)
 GROUP BY d.name, d.interval_seconds
 ORDER BY d.name;

\echo '== 5. Skills agents got from somewhere else, that nobody has said yes to'
-- The move takes only the ones an agent has (`active`), so these stay behind.
SELECT a.owner_user_id AS waits_for, a.agent_id, g.display_name AS agent, a.skill_id
  FROM skills_v1_authored a
  JOIN agents_v1_agents g USING (agent_id)
 WHERE a.status = 'pending'
 ORDER BY a.owner_user_id, a.agent_id, a.skill_id;

ROLLBACK;
