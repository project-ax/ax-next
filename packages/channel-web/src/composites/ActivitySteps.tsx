/**
 * A composite: what the agent did, folded into one quiet line ABOVE its reply.
 *
 * CLOSED BY DEFAULT. This used to start open, on the argument that a
 * disclosure that starts shut answers "what did it do" only for people who
 * click. In practice a 48-step turn pushed the answer off screen under a wall
 * of shell commands. The title now answers the question on its own —
 * "Read a file, ran 2 commands", or, while it runs, what the agent says it is
 * doing — and the rows are one click away for whoever wants them.
 *
 * NO CARD. The title is plain muted text with a chevron, the way the reply's
 * own clock is plain text: chrome around it made a list of side effects look
 * like the main event.
 *
 * Inside, a run of the same kind of built-in step folds into one row ("Ran 6
 * commands"), and the raw command / path / query sits behind each row's own
 * chevron, in monospace — the words first, the machine's view on request.
 * A step's one-line summary takes the place of the rows it stands for, with
 * those steps inside it.
 *
 * SKILLS ARE NAMED. Each skill the agent used has a row of its own, once, where
 * it was first used: "Used Ticket triage, from Noor Haddad". It is never in a
 * folded run or in a summary's row. The name leads to the skill's page. More
 * than three share one row, unless there is nothing but skills to show; then
 * the line opens to their names.
 *
 * EXCEPTIONS ARE MARKED WHERE THEY ARE. A failed step and a held one never
 * fold into a group, and keep a mark, with a shape and a colour, and say it in
 * words (a colour alone is not a signal a colour-blind reader can read —
 * TASK-419). Shut, only a HOLD puts a mark on the title, because only a hold
 * needs the reader to do something; a failed command the agent worked around
 * is not news. A failure stays off the title too, except in words when it is
 * the panel's only step (`stepsTitle`).
 *
 * UNTRUSTED TEXT STAYS TEXT. A step's words (up to 200 characters: an MCP
 * server names its own tools), its input (up to 120: tool and model input) and
 * a summary (up to 120: the model's words) are fenced upstream (`fenceLine`),
 * and here each is only ever a text child of `Text`. Nothing is built from
 * them: no `title`, no label, no other attribute. Every row wraps anywhere, so
 * a long unbroken run (a path, a token) is all on screen, and a `title` would
 * only repeat it (TASK-503). A skill's title and its author's name are text
 * other people wrote as well, so each also keeps its own direction (`bdi`).
 */
import { defineComposite, Disclosure, fileIcon, StatusMark, Text } from '@project-ax/ui';
import { liveNote, type ActivityEntry } from '@/lib/reply-groups';
import type { StepSkill, StepSkills } from '@/lib/step-skills';
import {
  isUsedSkill,
  nameSkill,
  skillTitleFromId,
  stepsTitle,
  type StepKind,
  type WorkspaceStep,
  type WorkspaceStepStatus,
} from '@/lib/workspace-steps';
import type { ThreadArtifact } from '@/lib/workspace-types';

/** The mark a step keeps: a failure's square, a hold's diamond. The rest are unmarked. */
const STEP_TONE: Record<WorkspaceStepStatus, 'danger' | 'warning' | null> = {
  done: null,
  running: null,
  // A hold that has since been answered (TASK-517): nothing left to do.
  settled: null,
  failed: 'danger',
  waiting: 'warning',
};

// The rail: the rows in a column, hung off a line at their start. Logical sides (start, not left), so the line follows
// the text's direction. Names inside a row hang off one of their own. The physical left-border width and the all-sides border colour would also trip the cascade
// guard: the forced-colours variants of Checkbox, Switch and RadioGroup set both later in ui.css. (Tailwind reads
// class names out of comments too, so this one names none.)
const RAIL = 'ax-flex ax-flex-col ax-gap-sm ax-ms-xs ax-border-s ax-border-solid ax-border-s-line-border ax-ps-lg';
// A row's own rows, inside a summary or a folded run.
const NESTED = 'ax-flex ax-flex-col ax-gap-xs';
// A step's words in a row: the mark at the first line, then the words. They wrap anywhere, so a long unbroken run
// shrinks inside the row and wraps, instead of pushing the row wider than the turn.
const WORDS = 'ax-flex ax-min-w-none ax-items-start ax-gap-xs ax-break-anywhere';
// The same for a row with a link in it. On a phone it is as tall as the rows that are buttons, and most of that is the
// link's: its padding moves nothing, and stays clear of the next row's when a long title wraps.
const SKILL_ROW = 'ax-flex ax-min-w-none ax-items-center ax-gap-xs ax-break-anywhere max-md:ax-min-h-touch max-md:ax-py-xs';
const LINK =
  'max-md:ax-py-md ax-text-fg-link ax-underline ax-underline-offset-2 focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';
// A command inside a summary row: its words (when it is marked), then the command, one above the other.
const COMMAND = 'ax-flex ax-min-w-none ax-flex-col ax-gap-xs';
// A row that holds a block of text (a folded step's words): it wraps anywhere too.
const TEXT_ROW = 'ax-break-anywhere';

type StepEntry = Extract<ActivityEntry, { kind: 'step' }>;

// A row's key is the number of its first step (`n`), and never its place in the list: rows come and go above it while
// the agent works, and one that is drawn anew loses the keyboard and closes.
type ActivityRow =
  /** A step summary and the steps it stands for: one row, the steps inside. */
  | { kind: 'intent'; text: string; steps: StepEntry[]; n: number }
  | StepEntry
  | { kind: 'group'; stepKind: Exclude<StepKind, 'other'>; steps: StepEntry[]; n: number }
  | SkillStep
  /** Many skills it used, in one row. */
  | { kind: 'skills'; used: SkillStep[] };

interface SkillStep {
  kind: 'skill';
  step: WorkspaceStep;
  skill: StepSkill;
  n: number;
}

/** More skills than this share one row, when there are other rows too. */
const A_FEW = 3;

/** "Ran 6 commands" — how a folded run of one kind reads. */
function groupLabel(kind: Exclude<StepKind, 'other'>, n: number): string {
  switch (kind) {
    case 'read':
      return `Read ${n} files`;
    case 'search':
      return `Searched files ${n} times`;
    case 'command':
      return `Ran ${n} commands`;
    case 'edit':
      return `Made ${n} edits`;
    case 'web':
      return `Looked up ${n} things on the web`;
  }
}

/**
 * Fold back-to-back finished steps of one built-in kind into a group. A step
 * that failed, is waiting or is still going stays its own row, and so does a
 * tool with words of its own (`other`). A skill has one row, the first time it
 * opened, and one for each time it didn't.
 */
function activityRows(entries: readonly ActivityEntry[], skillOf: (step: WorkspaceStep) => StepSkill | undefined): ActivityRow[] {
  const rows: ActivityRow[] = [];
  const used = new Map<string, SkillStep>();
  // A summary names the steps after it, up to the next thing the agent said:
  // "Checking for a virtual environment." IS "Ran 3 commands", so it takes
  // that row's place instead of sitting on top of it.
  let intent: Extract<ActivityRow, { kind: 'intent' }> | null = null;
  for (const entry of entries) {
    if (entry.kind === 'note') {
      intent = { kind: 'intent', text: entry.text, steps: [], n: entry.n };
      continue;
    }
    const { step, n } = entry;
    const skill = skillOf(step);
    if (skill !== undefined) {
      const row: SkillStep = { kind: 'skill', step, skill, n };
      if (isUsedSkill(step)) {
        if (used.has(step.skill)) continue;
        used.set(step.skill, row);
      }
      rows.push(row);
      continue;
    }
    if (intent !== null) {
      // It has a row once it has a step that isn't a skill.
      if (intent.steps.length === 0) rows.push(intent);
      intent.steps.push(entry);
      continue;
    }
    const kind = step.kind ?? 'other';
    if (kind === 'other' || step.status !== 'done') {
      rows.push(entry);
      continue;
    }
    const prev = rows[rows.length - 1];
    if (prev?.kind === 'group' && prev.stepKind === kind) {
      prev.steps.push(entry);
    } else if (prev?.kind === 'step' && prev.step.status === 'done' && prev.step.kind === kind) {
      rows[rows.length - 1] = { kind: 'group', stepKind: kind, steps: [prev, entry], n: prev.n };
    } else {
      rows.push(entry);
    }
  }
  if (used.size <= A_FEW || used.size === rows.length) return rows;
  const all = [...used.values()];
  const others = new Set<ActivityRow>(all.slice(1));
  return rows.filter((row) => !others.has(row)).map((row) => (row === all[0] ? { kind: 'skills', used: all } : row));
}

/** Words with a skill's title in them, from `at` on: a link when the reader can open its page. */
function WithTitle({ text, at, skill: { title, link } }: { text: string; at: number; skill: StepSkill }) {
  const name = <bdi>{title}</bdi>;
  return (
    <>
      {text.slice(0, at)}
      {link === undefined ? (
        name
      ) : (
        <a href={link.href} onClick={link.onClick} className={LINK}>
          {name}
        </a>
      )}
      {text.slice(at + title.length)}
    </>
  );
}

/** Where a skill's title starts in its step's words: after "Used" or "Using". */
const titleAt = (text: string): number => text.indexOf(' ') + 1;

/** "Used Ticket triage, from Noor Haddad", or without "Used" where there is nothing but skills. */
function SkillRow({ row: { step, skill }, nameOnly }: { row: SkillStep; nameOnly: boolean }) {
  const tone = STEP_TONE[step.status];
  return (
    <li className={SKILL_ROW}>
      {tone !== null && <StatusMark tone={tone} />}
      <Text role="meta" inline>
        {nameOnly ? <WithTitle text={skill.title} at={0} skill={skill} /> : <WithTitle text={step.text} at={titleAt(step.text)} skill={skill} />}
        {isUsedSkill(step) && skill.author !== undefined && (
          <>
            , from <bdi>{skill.author}</bdi>
          </>
        )}
      </Text>
    </li>
  );
}

function SkillsRow({ used }: { used: readonly SkillStep[] }) {
  return (
    <li>
      <Disclosure
        summary={
          <Text role="meta" inline>
            Used {used.length} skills
          </Text>
        }
      >
        <ul role="list" className={RAIL}>
          {used.map((row) => (
            <SkillRow key={row.step.skill} row={row} nameOnly />
          ))}
        </ul>
      </Disclosure>
    </li>
  );
}

/** A step's words: its mark, when it failed or is held, then what it did, in the row's own muted colour. */
function StepWords({ step }: { step: WorkspaceStep }) {
  const tone = STEP_TONE[step.status];
  return (
    <>
      {tone !== null && <StatusMark tone={tone} />}
      <Text role="meta" inline>
        {step.text}
      </Text>
    </>
  );
}

/** One step: its words, opening onto the raw "which one" when it has one. */
function StepRow({ step }: { step: WorkspaceStep }) {
  if (step.detail === undefined) {
    return (
      <li className={WORDS}>
        <StepWords step={step} />
      </li>
    );
  }
  return (
    <li>
      <Disclosure summary={<StepWords step={step} />}>
        <Text role="code">{step.detail}</Text>
      </Disclosure>
    </li>
  );
}

/**
 * One summary row: "Checking for an available virtual environment." Opens
 * onto the steps it stands for, each still marked if it failed or is held.
 * A held step raises its mark on the row too, because that one needs the
 * reader; a failure's mark stays inside, as on the title.
 */
function IntentRow({ row }: { row: Extract<ActivityRow, { kind: 'intent' }> }) {
  const waiting = row.steps.some(({ step }) => step.status === 'waiting');
  return (
    <li>
      <Disclosure
        summary={
          <>
            {waiting && <StatusMark tone="warning" />}
            <Text role="meta" inline>
              {row.text}
            </Text>
          </>
        }
      >
        <ul role="list" className={NESTED}>
          {row.steps.map(({ step: s, n }) => {
            // "Ran a command" three times says nothing; the command does. A
            // failed or held one also says so, on screen, above its command.
            if (s.kind === 'command' && s.detail !== undefined) {
              return (
                <li key={n} className={COMMAND}>
                  {STEP_TONE[s.status] !== null && (
                    <span className={WORDS}>
                      <StepWords step={s} />
                    </span>
                  )}
                  <Text role="code">{s.detail}</Text>
                </li>
              );
            }
            return <StepRow key={n} step={s} />;
          })}
        </ul>
      </Disclosure>
    </li>
  );
}

function GroupRow({ row }: { row: Extract<ActivityRow, { kind: 'group' }> }) {
  return (
    <li>
      <Disclosure
        summary={
          <Text role="meta" inline>
            {groupLabel(row.stepKind, row.steps.length)}
          </Text>
        }
      >
        <ul role="list" className={NESTED}>
          {row.steps.map(({ step: s, n }) => (
            <li key={n} className={TEXT_ROW}>
              {/* A command's row says "Ran a command" six times; its detail is the useful part. */}
              {s.detail !== undefined ? <Text role="code">{s.detail}</Text> : <Text role="meta">{s.text}</Text>}
            </li>
          ))}
        </ul>
      </Disclosure>
    </li>
  );
}

/**
 * The finished title's file icon: the last card the reply published, picked
 * by `fileIcon` from its extension, exactly as `FileTile` picks that card's.
 */
function PublishedMark({ artifacts }: { artifacts: readonly ThreadArtifact[] }) {
  const Icon = fileIcon(artifacts[artifacts.length - 1]!.extension);
  return <Icon size={13} aria-hidden="true" className="ax-shrink-0" />;
}

export interface ActivityStepsProps {
  entries: readonly ActivityEntry[];
  live: boolean;
  /** Cards the reply published: the finished title ends with the last one's file icon. */
  published?: readonly ThreadArtifact[];
  /** What the page calls the skills in it. One that isn't in there goes by its id, with no link. */
  skills?: StepSkills;
}

export const ActivitySteps = defineComposite({
  name: 'ActivitySteps',
  purpose:
    "A turn's tool steps: one quiet title that says what the agent did, or is doing, opening onto a rail of steps, each raw input one click further.",
  render: ({ entries: said, live, published = [], skills }: ActivityStepsProps) => {
    const skillOf = ({ skill: id }: WorkspaceStep): StepSkill | undefined =>
      id === undefined ? undefined : (skills?.get(id) ?? { title: skillTitleFromId(id) });
    const entries = said.map((e): ActivityEntry => {
      const skill = e.kind === 'step' ? skillOf(e.step) : undefined;
      return e.kind === 'step' && skill !== undefined ? { ...e, step: nameSkill(e.step, skill.title) } : e;
    });
    const steps = entries.flatMap((e) => (e.kind === 'step' ? [e.step] : []));
    const rows = activityRows(entries, skillOf);
    const onlyNames = rows.every((row) => row.kind === 'skill' && isUsedSkill(row.step));
    const waiting = steps.some((s) => s.status === 'waiting');
    // While the reply streams, the title holds steady between one call's
    // result and the next call (see `stepsTitle`).
    const title = stepsTitle(steps, { live, note: live ? liveNote(entries) : undefined });
    // The one it names, if any: "Using Ticket triage…".
    const named = steps.find((s) => s.skill !== undefined && s.doing !== undefined && title.startsWith(s.doing));
    // Still going: the title shimmers. No dot beside it (Vinay, 2026-11-08);
    // the shimmer alone says "working", the way Claude's title does.
    const running = !waiting && (live || steps.some((s) => s.status === 'running'));
    // Only a hold marks the title: it needs the reader. A failed step's mark
    // stays on its own row inside, and a panel of that one step says so in the
    // title's words (see `stepsTitle`).
    return (
      <div data-testid="workspace-steps">
        <Disclosure
          summary={
            <>
              {waiting && <StatusMark tone="warning" />}
              <Text role="meta" inline working={running}>
                {named === undefined ? title : <WithTitle text={title} at={titleAt(title)} skill={{ title: skillOf(named)!.title }} />}
              </Text>
              {!live && published.length > 0 && <PublishedMark artifacts={published} />}
            </>
          }
        >
          <ul role="list" className={RAIL}>
            {rows.map((row) => {
              if (row.kind === 'skills') return <SkillsRow key="skills" used={row.used} />;
              // A summary may come with a skill, which has a row and that number too.
              if (row.kind === 'intent') return <IntentRow key={`intent-${row.n}`} row={row} />;
              if (row.kind === 'group') return <GroupRow key={row.n} row={row} />;
              if (row.kind === 'skill') return <SkillRow key={row.n} row={row} nameOnly={onlyNames} />;
              return <StepRow key={row.n} step={row.step} />;
            })}
          </ul>
        </Disclosure>
      </div>
    );
  },
});
