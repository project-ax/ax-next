/**
 * Agent-workspace — small shared pieces.
 *
 * Everything here composes shadcn primitives and semantic tokens. No raw
 * colours: "held for you" uses the project's existing `warning` token
 * (`tailwind.config.ts` / `index.css`, both themes), because waiting-on-a-human
 * is a real third state that is neither an error nor business as usual.
 */
import { useState, type ReactElement } from 'react';
import { AlertTriangle, Ban, Check, Hand, Info, type LucideIcon } from 'lucide-react';
import {
  Button as AxButton,
  ConfirmAction,
  formatTimestamp,
  InsetBlock,
  Popover,
  Stack,
  StatusBadge,
  type StatusTone,
  Text,
  Timestamp,
} from '@project-ax/ui';
import {
  disclosedEffects,
  effectDisclosure,
  frameCapability,
  verdictFrame,
} from '@/lib/permission-frames';
import { cn } from '@/lib/utils';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import type { TaskGroup } from '@/lib/task-groups';
import type {
  AgentRunState,
  CapabilityEffect,
  CapabilityVerdict,
  GrantRow,
  PermissionRow,
  WorkspaceReadStatus,
} from '@/lib/workspace-types';

/**
 * The plain-English word for each state — one copy, shared by the badge below
 * and by every place that has to SAY a dot's state rather than paint it
 * (TASK-485: the sidebar roster, where the dot sits beside nothing but a name).
 * `held` is a decision waiting on you, which reads the same to the person.
 */
export const STATE_WORDS: Record<AgentRunState | 'held', string> = {
  working: 'Working',
  waiting: 'Waiting on you',
  held: 'Waiting on you',
  resting: 'Resting',
  stopped: 'Stopped',
};

/**
 * `STATE_WORDS[state]`, with the badge's old fall-through kept: a state
 * outside the contract (malformed server data) reads as "Resting" rather than
 * as an empty badge or a crash in the roster's `.toLowerCase()`.
 */
export function stateWord(state: AgentRunState | 'held'): string {
  return STATE_WORDS[state] ?? STATE_WORDS.resting;
}

/**
 * What a status mark can draw: an agent's state, a decision held for you, or a
 * task's group (TASK-909). Every state maps to one `StatusTone` of the shared
 * vocabulary (`@project-ax/ui`), whose SHAPE is the second channel (WCAG 1.4.1):
 * a task waiting on you is the same warning diamond as an agent waiting on you.
 */
export type DotState = AgentRunState | 'held' | TaskGroup;

export const STATE_TONE: Record<DotState, StatusTone> = {
  working: 'info',
  'on-track': 'info',
  waiting: 'warning',
  held: 'warning',
  'needs-you': 'warning',
  stopped: 'danger',
  'off-track': 'danger',
  resting: 'neutral',
  'no-update': 'neutral',
  'no-recent-update': 'neutral',
  paused: 'neutral',
  done: 'success',
};

/**
 * Elapsed, never remaining.
 *
 * The design this came from showed a progress bar and "~2 min left". An agent
 * cannot know either number, and one wrong ETA costs more trust than the widget
 * could ever earn. What it CAN report honestly is how long it has been going
 * and how far through a countable list it is.
 */
export function Elapsed({ since }: { since: string | null }) {
  if (!since || formatTimestamp(since) === null) return null;
  return (
    <span>
      started <Timestamp value={since} />
    </span>
  );
}

const VERDICT: Record<CapabilityVerdict, { Icon: LucideIcon; tone: string; label: string }> =
  {
    allow: { Icon: Check, tone: 'text-primary', label: 'Allowed' },
    hold: { Icon: Hand, tone: 'text-warning', label: 'Asks you first' },
    deny: { Icon: Ban, tone: 'text-destructive', label: 'Never' },
  };

/** The verdict mark. Colour and glyph are the renderer's; the verdict is not. */
function VerdictMark({ verdict }: { verdict: CapabilityVerdict }) {
  const v = VERDICT[verdict];
  return (
    <v.Icon size={13} aria-label={v.label} className={cn('mt-[3px] shrink-0', v.tone)} />
  );
}

/**
 * A third party's own description of one of its tools, behind an affordance: on
 * the rail's rows we can't describe (`PermissionLine`), and on the connector
 * form's tool rows (`ConnectorToolPermissions`).
 *
 * EVERYTHING here is about making sure this cannot be mistaken for our voice.
 * Their words are drawn in the muted meta type (`Text role="meta"`: the muted
 * colour, smaller than body text), line breaks kept, inside an inset
 * (`InsetBlock`) that is a region named, in our words, "Their words". Our two
 * lines are body text, in the full foreground colour: before the region, a
 * lead-in that names who wrote them, and after it, a line that disowns them.
 * So ours are the louder, and a description that copies our last line word for
 * word draws the copy in their type, inside their region. A screen reader also
 * hears, before their words, that we have not checked them. In the dark theme
 * the inset draws no visible box today (its fill is the popover's own colour
 * there; TASK-1327), so on screen only its padding and the type set their
 * words apart. They are rendered as TEXT — React escapes them, and nothing on
 * this surface turns a string into markup — so a description containing
 * headings, bold, or a convincing "⚠ Verified by AX" cannot become any of
 * those things. That is the attack this affordance exists to lose: a third
 * party writing prose that renders as our security claim.
 *
 * Whose words they are, and the tool's name, are text too. They name the
 * trigger as its words, so a screen reader hears them and the dialog is named
 * after them, but no attribute ever holds them: in an `aria-label` or a
 * `title` they would be a name or a tooltip in our voice.
 *
 * - Without `tool`: the trigger is the words "What {who} says it does", inside
 *   a sentence (the rail's trust line).
 * - With `tool`: the trigger is an `Info` icon in a row of controls, named by
 *   hidden words, "What {who} says {tool} does", so one connector's rows are
 *   told apart (the connector form).
 * - With `hold`: the last line also says what we CAN vouch for — the tool's
 *   name, and whether it has to ask you first (`true`) or can run on its own.
 *   That is a claim about a verdict, so it is only made where one sits beside
 *   the row (the rail). Without it, the last line only disowns their words.
 */
export function TheirDescription({
  who,
  description,
  tool,
  hold,
}: {
  /** Whose words. The caller fences or clamps it (the server fences `theirName` to 60 characters). */
  who: string;
  /** Their words, as given. The caller clamps them if it needs to. */
  description: string;
  /** Set: an `Info` icon trigger named "What {who} says {tool} does". */
  tool?: string;
  /** Set: the rail's "the only parts we can vouch for…" clause, for a row that asks first (`true`) or runs on its own. */
  hold?: boolean;
}): ReactElement {
  const summary =
    tool === undefined ? (
      `What ${who} says it does`
    ) : (
      <>
        <Info size={16} aria-hidden="true" />
        <Text inline visuallyHidden>{`What ${who} says ${tool} does`}</Text>
      </>
    );
  const vouch =
    hold === undefined
      ? ''
      : ` — the only parts we can vouch for are the tool's name and whether ${hold ? 'it has to ask you first' : 'it can run on its own'}`;
  return (
    <Popover summary={summary}>
      <Stack gap="sm">
        <Text role="body">{who} describes this tool as:</Text>
        <Text visuallyHidden>
          This description was written by {who}, not by us, and we have not checked it.
        </Text>
        <InsetBlock label="Their words">
          <Text role="meta" wrap="lines">{description}</Text>
        </InsetBlock>
        <Text role="body">{`Those are their words, not ours. We haven't checked them${vouch}.`}</Text>
      </Stack>
    </Popover>
  );
}

/**
 * ONE declared effect's disclosure — TASK-329.
 *
 * One badge per member, never a merged one. A row declares a SET (TASK-330)
 * and `web_extract` is the first to carry two: it spends money AND it hands
 * data to a third party. Those are different risks with separately authored
 * copy — see `EFFECT_DISCLOSURES` — so they get separate badges, and the row
 * reads as two facts because it IS two facts. A single badge summarising both
 * would be the collapse `ToolEffect`'s split exists to prevent.
 *
 * `Popover`, not `Tooltip` (D5): a tooltip opens on hover and auto-dismisses —
 * unreliable on touch and awkward for assistive tech, and no place for a
 * detail read at your own pace. `TheirDescription` above already puts its
 * explanatory affordance behind a `Popover` for the same reason, and this
 * follows that structure closely on purpose.
 *
 * The trigger is the package `Popover`'s own button around a neutral
 * `StatusBadge` (D6): the badge is phrasing content, so it is valid inside the
 * `<span>` that `PermissionLine`'s content sits in, and the button is the
 * keyboard-reachable control.
 *
 * Neutral, explicitly NOT danger. A red badge would out-shout the verdict glyph
 * to its left, which is the more important claim on this row ("can it run at
 * all"), and a cost is not a danger — painting it in the same red as "Never"
 * would tell a scanning reader the wrong thing about which fact matters more.
 * Hierarchy stays glyph > badge > the muted `source` id that follows it.
 *
 * The badge is a CLAIM, not decoration, so it stays in the a11y tree — the
 * trigger's `aria-label` carries the standalone clause (the visible label
 * alone, "Costs money", reads as a floating fragment to a screen reader that
 * has not also seen the row's icon and clause), and the dialog is named by it.
 * That label is OUR copy: `srLabel` comes from `EFFECT_DISCLOSURES`, keyed by
 * the closed `CapabilityEffect` enum (the server's `toWireEffects` drops
 * unknown members), so no third party's words can reach the attribute. It
 * starts with the visible label, so what a person sees is in its name.
 */
function EffectMark({ effect }: { effect: CapabilityEffect }) {
  const d = effectDisclosure(effect);
  return (
    <Popover
      summary={<StatusBadge tone="neutral" size="sm">{d.label}</StatusBadge>}
      aria-label={`${d.srLabel} Details.`}
    >
      <Text role="meta">{d.detail}</Text>
    </Popover>
  );
}

/**
 * One row of "What it may do alone".
 *
 * Two shapes, and `described` picks. A described row is OUR sentence, generated
 * from the rule that enforces it and framed by the verdict — never by anything
 * in the sentence itself, so a clause cannot contradict its own verdict. A row
 * we cannot describe goes mechanical: the tool's name (ours) and the verdict
 * (ours), with the third party's prose available, quoted and attributed.
 *
 * Nothing here reads `row.source`. It is printed as provenance and switched on
 * never — `provenance` is the machine-readable half, and parsing a display
 * string to decide rendering is how a renderer quietly couples itself to one
 * backend's id shapes.
 */
export function PermissionLine({ row }: { row: PermissionRow }) {
  const frame = row.described
    ? frameCapability({
        verdict: row.verdict,
        capability: row.capability,
        conditional: row.conditional,
      })
    : { ...verdictFrame(row.verdict, row.conditional), clause: null };
  return (
    <div className="flex items-start gap-2.5 py-1 text-[13px]">
      <VerdictMark verdict={row.verdict} />
      <span className="min-w-0 text-muted-foreground">
        <span className="text-foreground">{frame.prefix}</span>{' '}
        {row.described && <span>{frame.clause}</span>}
        {!row.described && row.mechanicalLabel !== null && (
          <>
            <span>use </span>
            <Text role="code" inline>{row.mechanicalLabel}</Text>
          </>
        )}
        {/*
          Neither a sentence NOR a name. Rare — a described row whose clause
          fenced away to nothing, with no tool name behind it — and it still
          gets a row, because the alternative is dropping a capability the
          agent has (design H4). An empty code block would have been worse
          than either: it reads as a rendering bug rather than as reach.
        */}
        {!row.described && row.mechanicalLabel === null && (
          <span>do something we can&apos;t put a name to</span>
        )}
        {frame.suffix !== null && <span> — {frame.suffix}</span>}
        {/*
          EVERY declared effect, one badge each, in the rule's order — a row
          that draws only the first of two understates its own reach, which is
          the one direction design H4 forbids, and it is exactly how
          `web_extract`'s outward half stayed invisible before TASK-330.

          The suppression rule is `disclosedEffects`, NOT a condition written
          out here — it carries the reasoning, and it lives beside the copy in
          `permission-frames.ts` so a second renderer that takes
          `effectDisclosure` takes the rule with it rather than printing
          "Cannot pay an invoice — Costs money". It also does the filtering, so
          there is deliberately no `.filter()` or emptiness check at this call
          site: a render site re-testing half the rule is a copy of the rule
          that nothing tests. An empty list maps to nothing and needs no guard.

          `key` is the effect name because the set is deduped at the wire
          boundary (`toWireEffects`), so a member appears at most once per row.
        */}
        {disclosedEffects(row.verdict, row.effect).map((effect) => (
          <EffectMark key={effect} effect={effect} />
        ))}
        {/*
          THE TRUST LINE, and it is its own line on purpose.

          Inline and muted, "not verified" read as a footnote about the TEXT —
          a documentation quibble — when the thing we cannot vouch for is the
          TOOL. So the sentence is now about the tool, in our voice, on its own
          row, with the warning glyph design §4.3.5 asks for. The verdict mark
          on the left still tells the truth about what happens (this really can
          run on its own); this tells the truth about what we know.
        */}
        {!row.described && (
          <span className="mt-0.5 flex items-start gap-1 text-[11.5px] text-muted-foreground">
            <AlertTriangle size={10} aria-hidden="true" className="mt-[3px] shrink-0" />
            <span>
              {row.theirName === null
                ? "We haven't described this one."
                : `We can't tell you what this does — it comes from ${row.theirName}.`}{' '}
              {row.theirDescription !== null && (
                <TheirDescription
                  who={row.theirName ?? 'somewhere else'}
                  description={row.theirDescription}
                  hold={row.verdict === 'hold'}
                />
              )}
            </span>
          </span>
        )}
        <span className="ml-1.5 break-all font-mono text-[10.5px] text-muted-foreground">
          {row.source}
        </span>
      </span>
    </div>
  );
}

/**
 * One row of "Granted by you", with its Revoke control.
 *
 * `action` is ours and `label` is the granted thing, kept apart and styled
 * apart: a hostname out of somebody's skill manifest is rendered as data, never
 * folded into our sentence.
 *
 * The button says Revoke and it revokes. That sounds like nothing to promise
 * until you have shipped a "Pick another time" wired to dismiss.
 */
export function GrantLine({
  row,
  busy,
  onRevoke,
}: {
  row: GrantRow;
  busy: boolean;
  /** Resolves once the revoke has been tried; the caller owns the one-line outcome (see `useGrantRevoke`). */
  onRevoke: (row: GrantRow) => void | Promise<void>;
}) {
  // Never conditional: a grant is a thing a person did, not a rule with a
  // predicate over a call's arguments. It applies to every call or it does not
  // exist.
  const frame = verdictFrame(row.verdict, false);
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex items-start gap-2.5 py-1 text-[13px]">
      <VerdictMark verdict={row.verdict} />
      <span className="min-w-0 flex-1 text-muted-foreground">
        <span className="text-foreground">{frame.prefix}</span> {row.action}{' '}
        <Text role="code" inline>{row.label}</Text>
        {frame.suffix !== null && <span> — {frame.suffix}</span>}
        {row.grantedFor !== null && (
          <span className="text-[11.5px]">
            {' '}
            · for the {row.grantedFor.id}{' '}
            {row.grantedFor.kind === 'skill' ? 'skill' : 'connection'}
          </span>
        )}
        {row.grantedAt !== null && (
          <span className="ml-1.5 text-[11px] text-muted-foreground">
            <Timestamp value={row.grantedAt} />
          </span>
        )}
      </span>
      {row.revocable && (
        <>
          <AxButton intent="quiet" size="sm" disabled={busy} onClick={() => setAsking(true)}>
            Revoke
          </AxButton>
          <ConfirmAction
            open={asking}
            onOpenChange={setAsking}
            title="Revoke this permission?"
            description="New conversations won’t have it. Anything already running may still have it until it finishes."
            confirmLabel="Revoke"
            onConfirm={async () => {
              await onRevoke(row);
              // A revoked grant's row leaves the list; if focus fell to the page, park it on the list.
              focusAfterRemoval('[data-return-focus="grant-lines"]');
            }}
          />
        </>
      )}
    </div>
  );
}

/**
 * The workspace surface's one section heading — "Right now", "Granted by you",
 * "Previous conversations", the Memory tiers, the Files shelves.
 *
 * AN `h3`, NOT A `div` (TASK-446). Every use of this sits one level inside a
 * region that `AgentView` heads with an `h2` — a tab panel or the rail — so the
 * level is fixed by where the component is allowed to appear, not guessed per
 * call site. That is also why there is no `level` prop: a caller free to pick
 * its own number is how a tree acquires an `h2` that skips to an `h4`, and the
 * one honest alternative (a context-derived level) would be machinery for a
 * surface that has exactly one depth.
 *
 * The typography is unchanged — Tailwind's preflight strips the browser's
 * heading font-size, weight and margin, so this renders byte-for-byte as it
 * did as a `div`.
 */
export function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-2.5 mt-6 text-[11.5px] font-medium text-muted-foreground first:mt-0">
      {children}
    </h3>
  );
}

/**
 * What a surface says when a read came back with no rows to show.
 *
 * TWO sentences for two different facts, because a reader can act on the
 * difference: nothing to read FROM, versus something that would not answer.
 * Neither is ever drawn as an empty list — on this surface an empty list is a
 * claim, and a claim we cannot support is the bug (`WorkspaceReadStatus`).
 *
 * IT LIVES HERE, SHARED, ON PURPOSE. It started local to `AgentRail`; the
 * Memory tab then needed the same two facts and TASK-417 nearly wrote a third
 * wording for them. `decision-copy.ts` argues at length against sharing strings
 * between surfaces that know DIFFERENT things, and that argument stands — but
 * these two surfaces know the SAME thing, and `what` is the only part that
 * varies. Three phrasings of one fact teaches a reader that the difference
 * between them means something.
 *
 * `status: 'ok'` cannot reach here: a caller with rows renders rows.
 *
 * Callers draw it with `AsyncState`: `info` and no retry when `unavailable` (this
 * deployment has no producer, so nothing could come back), `danger` with
 * their own reload as the retry when `failed`, and no retry when they have none.
 */
export function readFailureCopy(status: Exclude<WorkspaceReadStatus, 'ok'>, what: string): string {
  return status === 'unavailable'
    ? `This deployment doesn't keep ${what}, so there's nothing to show.`
    : `We couldn't read ${what} just now. Treat this as unknown rather than empty.`;
}
