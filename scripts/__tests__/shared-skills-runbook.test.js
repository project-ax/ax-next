// Guard: the runbook of the release with shared skills (deploy/GKE.md, 4j) runs what it names, only
// against the cluster it names, and explains what the tools and the host really print.
//
// WHY THIS EXISTS. 4j is read by somebody who deploys and hasn't seen the code, on the one day when
// there is no second try: the move it is about runs once and has no undo. The default kubectl
// context on our machines is prod, so every kubectl line names its context.
//
// The preview itself is tested in @ax/cli (admin-preview-shared-skills.test.ts) and the SQL in
// @ax/preset-k8s (before-shared-skills-sql.test.ts), both on a real Postgres. Here are the words
// around them. Plain file reads plus one `git ls-files`: no network, no Docker, no build.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(join(repoRoot, rel), 'utf-8');
const SQL = 'presets/k8s/sql/before-shared-skills.sql';
const HEADING = '### 4j. Upgrading to shared skills';

const gke = read('deploy/GKE.md');
const at = gke.indexOf(HEADING);
const section = gke.slice(at, gke.indexOf('\n---\n', at));
/** With each line break read as a space, for sentences that wrap. */
const prose = section.replace(/\s+/g, ' ');

/** The lines inside ``` fences that aren't `#` comments: what a reader pastes. */
const commandsIn = (text) =>
  [...text.matchAll(/^```bash\n([^]*?)^```$/gm)]
    .flatMap(([, block]) => block.split('\n'))
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
const commands = commandsIn(section);
/** From this heading to the next. */
const under = (heading) => section.slice(section.indexOf(`\n${heading}\n`) + 1).split(/\n(?=#### )/)[0];

/** What code logs: the first argument of every `logger.<level>(` call in a file. */
const logged = (rel, prefix = '') =>
  [...read(rel).matchAll(/logger\.\w+\((?:`\$\{EVENT\}([^`]*)`|'([^']+)')/g)].map(([, event, whole]) => whole ?? prefix + event);

describe('the runbook of the release with shared skills (GKE.md 4j)', () => {
  it("sits after 4i's closing rule and before Step 5, with its own rule", () => {
    const before = gke.indexOf("### 4i. Change an account's email");
    const step5 = gke.indexOf('\n## Step 5');
    expect(before).toBeGreaterThan(-1);
    expect(gke.indexOf('\n---\n', before)).toBeLessThan(at);
    expect(at).toBeLessThan(step5);
    expect(gke.indexOf('\n---\n', at)).toBeLessThan(step5);
  });

  it('names its context on every kubectl command, and never switches the default', () => {
    const count = (line, re) => (line.match(re) ?? []).length;
    const run = commands.filter((line) => /\bkubectl /.test(line.replace(/\s#.*$/, '')));
    expect(run.length).toBeGreaterThan(10);
    const bare = (line) => line.replace(/\s#.*$/, '');
    expect(run.filter((l) => count(bare(l), /\bkubectl /g) !== count(bare(l), /\bkubectl --context "\$KCTX"/g))).toEqual([]);
    expect(run.filter((line) => /use-context|set-context/.test(line))).toEqual([]);
    expect(commands.filter((line) => line.startsWith('KCTX='))[0]).toMatch(/^KCTX=<your GKE context>/);
  });

  it('looks before it deploys, and only reads: a command there is, and a script git tracks', () => {
    const steps = [...section.matchAll(/^#### (Step \d: .*)$/gm)].map(([, title]) => title);
    expect(steps).toEqual([
      'Step 1: see what the move will do',
      'Step 2: five more things to look at',
      'Step 3: back up',
      'Step 4: deploy',
      'Step 5: check',
    ]);
    expect(section).toContain('"/opt/ax-next/host/dist/main.js", "admin", "preview-shared-skills"');
    expect(read('container/agent/Dockerfile')).toContain('/opt/ax-next/host/dist/main.js');
    expect(read('packages/cli/src/commands/admin.ts')).toContain('preview-shared-skills');

    const files = commands.flatMap((line) => [...line.matchAll(/--from-file=look\.sql=(\S+)/g)].map(([, path]) => path));
    expect(files).toEqual([SQL]);
    execFileSync('git', ['ls-files', '--error-unmatch', '--', SQL], { cwd: repoRoot, stdio: 'pipe' });
    const psql = commandsIn(section.slice(0, section.indexOf('#### Step 3'))).filter((line) => /^psql /.test(line));
    expect(psql).toHaveLength(1);
    expect(psql[0]).toContain('-v ON_ERROR_STOP=1');
    expect(psql[0]).not.toMatch(/ -c /);
  });

  it('explains each list of the SQL, and each reason the preview gives', () => {
    const headers = [...read(SQL).matchAll(/^\\echo '(== .+)'$/gm)].map(([, header]) => header.replaceAll("''", "'"));
    expect(headers).toHaveLength(5);
    for (const header of headers) expect(prose, header).toContain(header);

    const preview = read('packages/cli/src/__tests__/admin-preview-shared-skills.test.ts');
    const reasons = [
      'excluded', 'others-use-agent', 'another-person', 'connector-gone', 'connector-corrupt', 'needs-key', 'needs-sign-in',
      'attachment-cap',
    ];
    for (const reason of reasons) {
      expect(preview, `the preview's test doesn't have ${reason}`).toContain(reason);
      expect(section, `4j does not explain ${reason}`).toContain(`\`${reason}\``);
    }
  });

  it('goes back in the order that keeps chats going, and keeps the move away from a restored database', () => {
    const back = commandsIn(under('#### If you have to go back'));
    const at = (part) => back.findIndex((line) => line.includes(part));
    const steps = [
      'delete pods -n ax-next-runners',
      'rollout status',
      'ax.io/storage-helper',
      '--replicas=0',
      '--replicas=1',
    ].map(at);
    expect(steps).not.toContain(-1);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
  });

  it("goes forward again with the statement that is tried on a real database, and the look-back's switch", () => {
    // @ax/preset-k8s runs it: shared-skills-move-composition.test.ts takes it from here.
    const STATEMENT = "UPDATE agents_v1_moves SET done_at = NULL WHERE name = 'shared-skills-1' AND agent_id IS NULL;";
    const forward = under('#### Going forward again');
    expect(commandsIn(forward).filter((line) => line.includes('agents_v1_moves'))).toEqual([`-c "${STATEMENT}"`]);
    expect(section.split(STATEMENT)).toHaveLength(2);
    expect(forward.indexOf(STATEMENT)).toBeLessThan(forward.indexOf('**2. Deploy the new image**'));
    expect(read('packages/agents/src/shared-skills-move.ts')).toContain("MOVE = 'shared-skills-1'");
    for (const part of ['#### If you have to go back', '#### Going forward again']) expect(under(part)).toContain('`skill-reflection`');
  });

  it('names only log lines there are, and says what to do when the move has trouble', () => {
    const real = new Set([
      ...logged('packages/agents/src/shared-skills-move.ts', 'agents_shared_skills_move_'),
      ...logged('packages/skills/src/move-to-shared.ts'),
      ...logged('packages/validator-skill/src/plugin.ts'),
    ]);
    expect(read('packages/agents/src/shared-skills-move.ts')).toContain("EVENT = 'agents_shared_skills_move_'");
    // `done` and `unfinished` are one call.
    expect(real.delete("agents_shared_skills_move_${done ? 'done' : 'unfinished'}")).toBe(true);
    real.add('agents_shared_skills_move_done').add('agents_shared_skills_move_unfinished');
    const named = [...section.matchAll(/`((?:agents_shared_skills_move|skills_move|skill)_[a-z_]+)`/g)].map(([, event]) => event);
    expect(named.length).toBeGreaterThan(6);
    // The one that is gone is named to say so.
    expect(named.filter((event) => !real.has(event))).toEqual(['skill_quarantined']);
    for (const trouble of ['failed', 'unfinished', 'given_up']) expect(named).toContain(`agents_shared_skills_move_${trouble}`);
  });
});
