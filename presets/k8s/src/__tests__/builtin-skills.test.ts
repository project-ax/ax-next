import { it, expect, describe } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { splitSkillMd, parseSkillManifest } from '@ax/skills-parser';
import { checkDraftPath, SKILL_PROPOSE_DESCRIPTOR } from '@ax/tool-skill-propose';
import { POD_SCRATCH_ROOT } from '../../../../packages/sandbox-protocol/src/bootstrap.js';
import { loadBuiltinSkills } from '../builtin-skills/index.js';

// Every builtin is pure know-how — it declares NO capabilities (TASK-100 removed
// the skill capability block; the reach it teaches is a connector the user
// approves, never granted by the builtin itself) + no helper files. Parametrized
// so a new builtin gets the same contract for free.
describe.each([['ax-skill-creator'], ['ax-connector-creator']])(
  'builtin skill %s',
  (id) => {
    it('loads as text only: no capabilities, no connectors, no files', () => {
      const skills = loadBuiltinSkills();
      const s = skills.find((x) => x.id === id);
      expect(s).toBeDefined();
      // TASK-100 — the loader no longer carries a capabilities field at all.
      expect('capabilities' in s!).toBe(false);
      expect(s!.files ?? []).toEqual([]);
      expect(s!.bodyMd.length).toBeGreaterThan(0);
      // A skill brings no connector, so the loader hands on none.
      expect('connectors' in s!).toBe(false);
    });
  },
);

// Invariant #4 guard (TASK-100): NO shipped builtin skill manifest may carry a
// `capabilities` block — the parser hard-rejects one, so a stray block would fail
// to load at boot. This walks every builtin SKILL.md and asserts its frontmatter
// parses cleanly (which can only happen when it is cap-free).
describe('invariant #4 — no builtin skill manifest carries a capabilities block', () => {
  const dir = fileURLToPath(new URL('../builtin-skills/', import.meta.url));
  const builtinIds = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);

  it.each(builtinIds.map((id) => [id]))('%s/SKILL.md parses cap-free', (id) => {
    const md = readFileSync(fileURLToPath(new URL(`../builtin-skills/${id}/SKILL.md`, import.meta.url)), 'utf8');
    const split = splitSkillMd(md);
    expect(split).not.toBeNull();
    if (split === null) return;
    const parsed = parseSkillManifest(split.manifestYaml);
    // A capabilities block would make this `capability-block-forbidden`.
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect('capabilities' in parsed.value).toBe(false);
  });
});

it('loads BOTH builtins (ax-skill-creator + ax-connector-creator)', () => {
  const ids = loadBuiltinSkills().map((s) => s.id);
  expect(ids).toEqual(expect.arrayContaining(['ax-skill-creator', 'ax-connector-creator']));
});

it('ax-connector-creator drives the connector_propose authoring loop', () => {
  const s = loadBuiltinSkills().find((x) => x.id === 'ax-connector-creator');
  expect(s).toBeDefined();
  // The builtin must point the agent at the real model-facing tool (TASK-95),
  // not a host-only hook name — a SKILL.md naming a non-existent tool is a
  // half-wired skill (invariant #3).
  expect(s!.bodyMd).toContain('connector_propose');
  // Requests go to a workspace admin; there is no in-chat approval card.
  expect(s!.bodyMd).toContain('workspace admin');
  expect(s!.bodyMd).toContain('Connectors tab');
  expect(s!.bodyMd).not.toMatch(/approval card|approves? (one|the) card/i);
});

it('ax-connector-creator says how a skill and a connector meet: the skill names the service', () => {
  const { bodyMd } = loadBuiltinSkills().find((x) => x.id === 'ax-connector-creator')!;
  expect(bodyMd).toMatch(/names\s+the\s+service\s+in\s+words/);
  expect(bodyMd).not.toMatch(/references\s+this\s+connector|by\s+id\. Connector/);
});

describe('ax-skill-creator', () => {
  const body = () => loadBuiltinSkills().find((x) => x.id === 'ax-skill-creator')!.bodyMd;

  it('offers the skill through the real tool, with the arguments it takes', () => {
    expect(body()).toMatch(/skill_propose\(\{ path: '[^']+', asked: true \}\)/);
    expect(body()).toContain('replaces');
    expect(Object.keys(SKILL_PROPOSE_DESCRIPTOR.inputSchema.properties as object)).toEqual(['path', 'asked', 'replaces']);
  });

  it('has the agent write a draft where the tool reads it in a pod', () => {
    const paths = [...body().matchAll(/[^\s`']*\/\.skill-draft\/[^\s`']+/g)].map(([p]) => p.replace('<id>', 'an-id').replace(/\/SKILL\.md$/, ''));
    expect(paths).toHaveLength(3);
    for (const p of paths) expect(checkDraftPath(p, POD_SCRATCH_ROOT)).toMatchObject({ ok: true });
  });

  it('never teaches the agent that a skill is saved, or ready, before the person said yes', () => {
    expect(body()).toMatch(/nothing is saved\s+(until|unless)/i);
    expect(body()).not.toMatch(/next\s+turn|ready\s+on\s+their\s+next|becomes\s+available/i);
  });

  // **Teach a skill** opens a chat with "I want to teach you a skill." An agent that
  // did the job then would send the email it was only told about.
  it('writes down a job it is taught without doing it', () => {
    const skill = loadBuiltinSkills().find((x) => x.id === 'ax-skill-creator')!;
    expect(skill.manifestYaml).toContain('teach you a skill');
    expect(body()).toMatch(/use what they told you/i);
    expect(body()).toMatch(/don't do\s+the\s+job\s+just\s+to\s+write\s+it\s+down/i);
    expect(body()).toMatch(/your\s+own\s+idea[^.]*only\s+after/i);
    expect(body()).not.toMatch(/do it first/i);
  });

  it('leaves how to change a waiting card to the tool, and forbids it nowhere', () => {
    expect(body()).not.toMatch(/offer it once/i);
    expect(SKILL_PROPOSE_DESCRIPTOR.description).toMatch(/same title/);
  });

  // Who else reads the chat decides that, and only the host knows who does.
  it('leaves what to tell the person about the card to the answer', () => {
    expect(body()).toMatch(/\*\*offered\*\*:[^*]*`next`\s+says\s+what\s+to\s+tell\s+them/);
    expect(body()).not.toMatch(/say\s+so\s+in\s+one\s+sentence/i);
  });

  // The frontmatter an agent writes is a title and a description. The rest isn't on the card, so it isn't saved.
  it('writes only what the card shows', () => {
    const drafts = [...body().matchAll(/^---\n([\s\S]*?)\n---$/gm)].map((m) => m[1]!);
    expect(drafts.length).toBeGreaterThan(0);
    for (const draft of drafts) {
      const keys = [...draft.matchAll(/^([a-z]+):/gm)].map((m) => m[1]);
      expect(keys).toEqual(['title', 'description']);
    }
    expect(body()).not.toMatch(/connectors:|version:|capabilities/);
  });
});
