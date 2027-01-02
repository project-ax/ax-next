/**
 * Agent-workspace — the shapes the `/api/workspace/*` routes speak.
 *
 * These started life in `mock/` next to the clickable prototype. They now sit
 * in `src/lib/` because they are the real wire contract: `routes-workspace.ts`
 * produces them and the workspace components consume them.
 *
 * One shape is load-bearing and deliberately mirrors an existing contract:
 *
 *   - `Attendance` is the axis the whole design turns on. `tool.pre-call` has a
 *     10s ceiling (`@ax/ipc-protocol` IPC_TIMEOUTS_MS) and converts timeouts to
 *     `deny`, so a human can never be waited for inside it. Instead the host
 *     returns `hold` immediately in BOTH cases and the difference shows up one
 *     level up: an attended conversation parks on `session.next-message` and the
 *     agent executes the tool itself when the decision arrives; an unattended one
 *     ends the turn and the host replays the recorded call later.
 *
 * `Decision` is a PROJECTION of the row `@ax/decisions` owns, not a copy of it.
 * The projection is the point — see the interface below for what is dropped and
 * why. It is mirrored here rather than imported because plugins talk through
 * the hook bus, never through each other's modules (invariant 2).
 */

/**
 * Where the conversation that produced this decision is being watched, which
 * determines the park budget and therefore the execution path on approval.
 *
 *   - `attended`   — a live channel with a human expected to answer inside the
 *                    keepalive budget (web thread; Slack, with a longer budget).
 *                    The agent is still warm: it executes the call itself.
 *   - `unattended` — routine tick or webhook. Turn already ended, sandbox
 *                    reaped. The host replays the recorded call.
 *
 * An attended decision DEGRADES to unattended when the reaper gives up. That is
 * the same row either way, which is why the Today queue needs no special case
 * for "the user walked away mid-approval".
 */
/*
  The step row's shape has ONE home, and it is the module that builds rows
  (invariant 4). Mirroring it here would put the status vocabulary in two
  places, which is how a renderer ends up drawing a state the shaper stopped
  producing. The `.js` is deliberate: this file is reachable from the server
  (`server/routes-workspace.ts`), and Node's ESM resolver does not guess.
*/
import type { WorkspaceStep } from './workspace-steps.js';
import type {
  CheckInMiss,
  RoutineFireView,
  RoutineReplyOutput,
  RoutineReportStatus,
  TaskKind,
} from '@ax/routines-contract';
import { z } from 'zod';
import { ArtifactKindSchema } from '@ax/ipc-protocol/content-blocks';

/**
 * TASK-948 — a task's kind, the routines contract's own list (`TASK_KINDS`),
 * not a copy: `'stay-on-top' | 'get-done'`. What each is called, and how a
 * kind this page doesn't know is read, live in `./task-kinds.js`.
 */

export type { TaskKind };

export type Attendance = 'attended' | 'unattended';

export type DecisionKind = 'action' | 'grant';

/**
 * Which side runs the call once a human says yes — a consequence of
 * `Attendance`, not an independent choice.
 */
export type ExecutionPath = 'agent-executes' | 'host-replays';

/**
 * `stale` is not a failure — it is the freshness guard doing its job. The world
 * moved between hold-time and approval, so the decision RE-OPENS with what
 * changed instead of executing something the human would not have approved had
 * they seen the current state. Silent staleness is the failure mode that would
 * destroy trust in the whole surface.
 */
export type DecisionStatus =
  | 'pending'
  | 'executed'
  | 'approved-pending-agent'
  | 'dismissed'
  | 'stale'
  | 'expired'
  | 'failed';

/**
 * The two statuses that are still a QUESTION. Everything else is a receipt.
 *
 * Exported because three things have to agree on which rows are still open —
 * the queue's headline count, the queue's row list, and the sidebar's pending
 * badge — and three copies of a status list is how they stop agreeing.
 */
export const OPEN_DECISION_STATUSES: readonly DecisionStatus[] = [
  'pending',
  'stale',
];

/** True while a decision is still waiting on a human. */
export function isOpenDecision(d: { status: DecisionStatus }): boolean {
  return OPEN_DECISION_STATUSES.includes(d.status);
}

/**
 * Captured WITH the decision at hold-time. `value` is opaque to the UI — the
 * tool that produced the call decides what "unchanged" means (a thread's head
 * message id, a calendar slot etag, a document revision). `label` is the only
 * part a human reads, and the ONLY part a renderer may print: `kind` and
 * `value` are tokens, and nothing here parses one.
 *
 * `label` IS NULLABLE, and the guard is why (AW-7). The "checked against…"
 * clause describes hold-time; the instant the guard trips, that sentence is
 * false, so `@ax/decisions` strips it as it moves the row to `stale`. Repeating
 * it under an alert saying the world moved would be worse than silence (design
 * §3.4). A renderer therefore has to handle `label === null` — it is not a
 * defensive branch, it is the stale row's normal shape.
 *
 * Mirrors `packages/decisions/src/types.ts`. A divergence between the two is a
 * bug in one of them, not a variation.
 */
export interface FreshnessPredicate {
  kind: string;
  value: string;
  label: string | null;
}

/**
 * One decision, as the BROWSER sees it.
 *
 * This is a PROJECTION of `@ax/decisions`' `Decision`, and the difference is
 * deliberate — capability minimisation applies to a wire shape exactly as it
 * applies to a filesystem path (invariant 5). What the plugin stores and what a
 * renderer needs are not the same set, so the route hands over the second one:
 *
 *   - `call` is DROPPED as a structure. Its input is MODEL-AUTHORED, and the
 *     raw object never crosses (design H6). What crosses instead is `request`
 *     (TASK-699): the tool name and a FENCED, CAPPED text rendering of the
 *     input, on open rows only — because an approval that does not show what
 *     it approves is a rubber stamp, and the owner chose showing the call over
 *     hiding it. The SSE frame still carries none of it, and a test asserts
 *     both halves. `task` (TASK-906) is the same input read a second way: when
 *     the call starts a task or edits a routine's brief, its name,
 *     instructions, going-well-when and schedule, each fenced and capped on
 *     the server. It is agent-authored
 *     too, open rows only too, and never on the SSE frame either.
 *   - `ownerUserId` is DROPPED: it is always the caller, so it says nothing,
 *     and a user id on a page is one more identifier to leak.
 *   - `callFingerprint` / `ruleId` / `consumedAt` / `replayClaimedAt` /
 *     `replayedAt` / `replayError` are DROPPED: host bookkeeping. What a reader
 *     needs out of them is whether this can still be taken back, and that is
 *     `undoable` below — one derived boolean instead of four raw fields a
 *     client would have to re-derive it from, which is how a second copy of the
 *     decision machine gets built by accident (invariant 4).
 *
 * Everything kept is either something a renderer puts on screen or something it
 * has to branch on.
 */
/** See `Decision.request`. Every string here is server-fenced, agent-authored data. */
export interface DecisionRequest {
  /** The tool the call names, one fenced line (e.g. `mcp.github.create_issue`). */
  tool: string;
  /** The call's input as indented JSON, fenced and capped; null when there is none. */
  input: string | null;
  /** True when the cap cut `input` short — render it as the beginning, not the whole. */
  truncated: boolean;
}

/** TASK-906 — a task create or a routine brief edit on an OPEN row. Every string is server-fenced, agent-authored data. */
export interface DecisionTask {
  action: 'start' | 'change';
  /**
   * TASK-948 — the kind of task the call starts, or turns the routine into:
   * one of two words, never free text. Null when a change sets no task kind
   * (an edit of the brief alone, or a change back to a repeat routine).
   */
  kind: TaskKind | null;
  name: string | null;
  instructions: { text: string; truncated: boolean } | null;
  goodWhen: { text: string; truncated: boolean } | null;
  checksIn: string | null;
}

/**
 * TASK-932 — the task check-in an approval was held in, on an unattended row a
 * task the caller owns raised. A label for the person, never an authorization.
 * `routineId` is an opaque host id (the task page's address); `taskName` is the
 * task's own name, server-fenced to one line.
 */
export interface DecisionCheckIn {
  routineId: string;
  taskName: string;
}

export const ROUTINE_DECISION_OPERATIONS = ['routine_create', 'routine_update', 'routine_delete', 'routine_fire_now'] as const;
export type RoutineDecisionOperation = (typeof ROUTINE_DECISION_OPERATIONS)[number];

export interface Decision {
  /** Server-derived operation identity; carries no input or execution authority. */
  routineOperation?: RoutineDecisionOperation | null;
  /** Server-derived: the call names a tool we no longer have, so a yes changes nothing. */
  toolRetired?: boolean;
  /** Server-derived: about saving a skill, from before agents put skills on a card to read. A yes to it saves nothing. */
  oldSkillQuestion?: boolean;
  approvalScopes: ('once' | 'agent-routines')[];
  approvalScope?: 'once' | 'agent-routines';
  consentDeliveryState?: 'none' | 'pending' | 'delivered' | 'failed';
  consentGranted?: boolean | null;
  routineOutcome?: 'succeeded' | 'failed' | null;
  id: string;
  agentId: string;
  conversationId: string;
  kind: DecisionKind;
  attendance: Attendance;
  status: DecisionStatus;
  /**
   * Whether the rule that held this call said approving it cannot be taken
   * back. Captured at hold time. Whether the call waits out the undo window is
   * a different question, because others wait too: read `pendingUntil`.
   */
  irreversible: boolean;
  /** null when the action has nothing meaningful to re-check. */
  freshness: FreshnessPredicate | null;
  /** One line, the queue row. */
  summary: string;
  /** The paragraph shown when the row is expanded. */
  detail: string;
  /** The quoted artifact — the actual email body, the actual invite. */
  preview: { meta: string; body: string } | null;
  /**
   * WHAT THE HELD CALL WILL DO, as data (TASK-699): the tool it names and the
   * input the agent wrote for it. Non-null only while the decision is still a
   * question (`OPEN_DECISION_STATUSES`) — a receipt has no use for it.
   *
   * Unlike every other string on this row it is NOT host-authored, and the
   * renderer must treat it that way: draw it as text in a code block (React
   * escapes it; never `dangerouslySetInnerHTML`, never markdown), and never
   * feed it back anywhere as if a person wrote it. "Edit first" stays keyed to
   * `preview` for exactly that reason. The server has already fenced it —
   * surface-rewriting characters spelled out as `\uXXXX`, a size and line cap
   * — and `truncated` says whether the cap cut it.
   *
   * `input` is null when the call had no input worth showing (absent, `{}`,
   * or not serialisable); `tool` is always present when the block is.
   */
  request: DecisionRequest | null;
  /**
   * THE BRIEF THE HELD CALL WRITES (TASK-906), in its own fields — or null.
   * Non-null only on an open row whose call starts a task, or edits a
   * routine's name, instructions or going-well-when (or makes it a task,
   * which sends all three). An edit is drawn whatever the routine's kind:
   * the server can't look it up, and an existing task's new instructions
   * have to show whole.
   * `routineBriefFields` in `@ax/routines-contract` decides that. It covers
   * every call `routineTaskProposal`, the reading `@ax/decisions` words the
   * summary from, calls a task, so the block never shows less than the
   * row's headline claims; a repeat routine's edit reads "Wants to edit a
   * routine" over the neutral "What changes".
   *
   * Agent-authored, exactly like `request`, and drawn the same way: React
   * text, never markdown, never `dangerouslySetInnerHTML`. The server has
   * fenced every string in it. A field the call doesn't carry is null, so a
   * change shows only what it changes. It does not replace `request`: the
   * fields it leaves out (description, enabled, active hours, conversation)
   * are approved too, and the request block still shows them.
   */
  task: DecisionTask | null;
  /**
   * WHICH TASK IT CAME FROM (TASK-932), or null. Non-null only on an unattended
   * row held during a check-in of a task the caller owns. Null for everything
   * else, and whenever the routines read is absent, fails or is slow: it is a
   * label, so the queue never waits on it. Only an open row carries it: the list,
   * and the single read of an open row or an answer that leaves it open (the undo
   * answer, or an approve the freshness guard turned stale). A resolved row's
   * answers carry null, and `useDecisionQueue` keeps the label the row already
   * had (TASK-933). The client reads a malformed label as null (TASK-933). An
   * older server leaves it out, so read it as `d.checkIn ?? null`.
   */
  checkIn: DecisionCheckIn | null;
  primaryLabel: string;
  secondaryLabel: string;
  ghostLabel: string;
  /**
   * Authored outcome strings. Deliberately BOTH stored rather than derived:
   * the prototype this came from built the dismissed line by regexing the
   * approved one, which produced "You took over from Inbox — sent your reply"
   * for a reply that was never sent. Never derive a factual claim by string
   * surgery.
   */
  approvedText: string;
  dismissedText: string;
  createdAt: string;
  expiresAt: string;
  /** ISO, set when the decision left `pending`. Drives the undo window. */
  resolvedAt: string | null;
  /** Set only when the freshness guard fails. Human-readable. */
  staleReason: string | null;
  /**
   * ISO instant an approved action will ACTUALLY happen, when it has not
   * happened yet. Non-null only while it waits for the undo window to close.
   *
   * This is what stops the row claiming an outcome it has not observed (design
   * H1): for those ten seconds the status reads `executed` because the
   * AUTHORISATION is final, but nothing has gone out, and the row says so.
   *
   * Named for what it means to a reader, not for the host mechanism behind it:
   * `replayDueAt` is the plugin's word for its own replay queue, and a replay
   * queue is not a thing a browser knows about (invariant 1).
   */
  pendingUntil: string | null;
  /**
   * SERVER-DERIVED: true while the yes stands, the host is the one making the
   * call, and nobody has seen how it went. `pendingUntil` is only a forecast, so
   * it can end "about to go ahead" but never start "done"; this can. The queue
   * re-reads the row until it turns false. Optional, like `outcomeUnknown`: an
   * older server leaves it out, so read it as `d.outcomePending === true`.
   */
  outcomePending?: boolean;
  /**
   * NEVER ON THE WIRE: when this page first saw the outcome of a call it had
   * been waiting for (`outcomePending` turned false). The queue writes it, and
   * `isJustResolved` counts from it, so an outcome that lands long after the
   * yes is still on screen long enough to read.
   */
  outcomeSeenAt?: string;
  /**
   * Can this still be taken back? SERVER-DERIVED, and the only reason the raw
   * bookkeeping fields above are not on the wire.
   *
   * False the moment the call has actually been made — either the agent
   * re-issued it and the gate let it through, or the host performed it. Undo
   * cannot un-send an email, so once something has gone out the affordance is
   * not shown at all. A button that cannot do the thing it names is the worst
   * control this surface could ship.
   *
   * It does NOT include the time window: that is `UNDO_WINDOW_MS` measured
   * from `resolvedAt`, and the client counts it down itself so the button
   * disappears on a clock rather than on the next poll.
   */
  undoable: boolean;
  /**
   * SERVER-DERIVED (TASK-1046): true when the host made the call and got no
   * reliable answer, so the row is `failed` but it MAY have gone through. The
   * card says it cannot tell, rather than "nothing was completed". Optional,
   * like `checkIn`: an older server leaves it out, so read it as
   * `d.outcomeUnknown === true`.
   */
  outcomeUnknown?: boolean;
  /**
   * SERVER-DERIVED (TASK-1046, review F3): true when the host made a connector
   * call and the service answered that it did not work. The tool may have run
   * and done part of it, so `outcomeUnknown` is true too, and the card says
   * the service said no rather than "interrupted". Optional for an older
   * server: read it as `d.toolReportedError === true`.
   */
  toolReportedError?: boolean;
}

/**
 * `working` and `resting` are the only two the host can derive today (a live
 * session on one of the agent's conversations, or not). `waiting` arrives with
 * the `hold` verdict (AW-2) and `stopped` with the halted-agent state (AW-11);
 * both stay in the union so the renderers that already handle them keep
 * compiling, and neither is ever produced by `/api/workspace/state` yet.
 */
export type AgentRunState = 'working' | 'waiting' | 'resting' | 'stopped';

/**
 * TASK-1247 — how the person reading an agent stands with it:
 *
 *   - `creator`  — they made this personal agent;
 *   - `co-owner` — another of its owners, who can change it but not delete it
 *                  or edit its routines (those stay the creator's);
 *   - `audience` — it is only shared with them: they use it, they never
 *                  change it, and they don't see what it is doing;
 *   - `team`     — they are a member of the team that owns it.
 *
 * A label for the UI, never a permission: every write is still checked on the
 * server, against the live sharing settings.
 */
export type AgentAccess = 'creator' | 'co-owner' | 'audience' | 'team';

export interface WorkspaceAgent {
  id: string;
  /** The agent's `displayName`. */
  name: string;
  state: AgentRunState;
  /**
   * What it is doing right now, in plain words — `null` until the activity
   * line has a real producer (design §4.2, AW-8/AW-14). A null renders as the
   * state word alone; it is never filled with a placeholder phrase, because a
   * placeholder is indistinguishable from a claim.
   *
   * Always `null` for someone the agent is only shared with (`access:
   * 'audience'`, TASK-1247), as are `counter` and `startedAt`, and `state` is
   * `resting`: the line is the agent's, not theirs, and would describe its
   * owners' own conversations. The server never reads it for them.
   */
  now: string | null;
  /**
   * A real counter from the loop, or null. Deliberately NOT a percentage and
   * NOT an ETA: an agent cannot know how long it has left, and one wrong
   * "~2 min left" costs more trust than the widget could ever earn. Always
   * null until a tool reports one (AW-8).
   */
  counter: { done: number; total: number; unit: string } | null;
  /** ISO. The UI renders elapsed time from this instead of guessing remaining. */
  startedAt: string | null;
  /** Why it stopped. Only set when `state === 'stopped'`. */
  stoppedReason: string | null;
  /**
   * TASK-1247 — how the reader stands with this agent (see `AgentAccess`).
   * Always sent by this server, on `GET /api/workspace/state`'s rows and on
   * `GET /api/workspace/agents/:agentId`'s `agent`. Optional only so an older
   * server's answer, and older fixtures, still type-check: read a missing one
   * as the reader's own agent. The UI offers Settings unless it is
   * `audience`, and Delete only for `creator` or `team`.
   */
  access?: AgentAccess;
  /**
   * TASK-1247 — who shared this agent with the reader: its creator's display
   * name, fenced to one plain line of at most 80 code points. Present only
   * when `access` is `co-owner` or `audience` AND the agent is shared; absent
   * on the reader's own agents, on team agents, and on a co-owned agent that
   * is shared with nobody else. `null` means the name couldn't be looked up
   * (render a neutral "someone"). Never an email.
   */
  sharedBy?: string | null;
}

export type CapabilityVerdict = 'allow' | 'hold' | 'deny';

/**
 * Where a rail row's claim comes from. Mirrors `@ax/tool-policy`'s union rather
 * than importing it (invariant 2), and widens it with nothing: the two members
 * the policy plugin never emits — `grant` and `mcp` — are produced by the BFF,
 * from the grant record and the tool catalog respectively.
 *
 *   - `rule`     — an in-repo policy decision, reviewed in a diff.
 *   - `catalog`  — "this tool is reachable and no rule gates it". True about
 *                  the system, and NOT a reviewed policy decision. The rail
 *                  must not dress it up as one.
 *   - `grant`    — a durable grant a human made at runtime.
 *   - `mcp`      — a mechanical row for a third-party tool.
 *   - `unmapped` — reach we cannot describe (design §4.3.5).
 *
 * THE RENDERER SWITCHES ON THIS, NEVER ON `source`. `source` is an opaque
 * display token; parsing its prefix to decide rendering is the exact coupling
 * AW-3's boundary review called out, and it breaks the moment the alternate
 * per-tenant policy impl ships with different id shapes.
 */
export type CapabilityProvenance = 'rule' | 'catalog' | 'grant' | 'mcp' | 'unmapped';

/**
 * The declared real-world consequence of a rail row's call, orthogonal to
 * whether we allow it. Mirrors `@ax/tool-policy`'s `ToolEffect` rather than
 * importing it (invariant 2), same as `CapabilityProvenance` above.
 *
 *   - `spends`  — the call costs money, on EVERY use, not just the first.
 *     THIS IS A MONEY-ONLY CLAIM. It does not say the call is safe, and it
 *     says nothing at all about whether the same call is also `outward`.
 *     `web.extract` is the tool that proved why: it spends AND it hands the
 *     URL (and anything encoded in it) to a third party that sees the
 *     request, so it declares BOTH, and the rail shows both (TASK-330). Do
 *     not let a reader, or a future renderer, read `spends` as "harmless" or
 *     "contained" — a row that carries it may well carry `outward` too.
 *   - `outward` — a third party sees the call, or it cannot be taken back: a
 *     message sent, something posted where others can see it, a payment
 *     made. `lintRuleEffect` in `@ax/tool-policy` reads the declared SET with
 *     STRICTEST MEMBER WINS: an `outward` anywhere in it forbids `allow`, and
 *     a rule cannot buy its way back to `allow` by declaring something milder
 *     alongside it. So on the wire a row whose effects INCLUDE `outward` is
 *     always `hold` or `deny` — never `allow`.
 *
 * A row declares the whole SET of true things about its call, not one of
 * them. AN EMPTY SET MEANS UNCLASSIFIED — nobody has declared an effect for
 * this tool. It is not a claim that the call is free or contained; it is the
 * honest gap for a rule that predates TASK-263, or a catalog/MCP/grant row
 * with no rule behind it at all. There is exactly ONE spelling of that gap:
 * `[]`. Nothing here is nullable, because two spellings of "we don't know" is
 * how somebody comes to read one of them as "we checked, and it's fine".
 *
 * ONE OF FOUR HAND-COPIES (TASK-408). Widening this union alone is caught by
 * `tsc`, via `EFFECT_DISCLOSURES`'s `Record<CapabilityEffect, …>` — but that is
 * the harmless direction. A member that exists in `@ax/tool-policy`'s
 * `ToolEffect` and is MISSING here, or missing from the `KNOWN_EFFECTS`
 * allow-list, compiles clean and is dropped on the way to the wire, so the rail
 * claims less reach than the tool has. `__tests__/server/effect-mirror-drift.test.ts`
 * is what covers that: it pins all four copies as text and round-trips every
 * member through the real wire projection.
 */
export type CapabilityEffect = 'outward' | 'spends';

/**
 * One row of "What it may do alone".
 *
 * GENERATED, never authored here. A row is one of two things and the boolean
 * says which:
 *
 *   - `described: true`  — `capability` is OUR claim, authored on the rule that
 *     enforces it and CI-linted for shape. Rendered through the verdict's frame
 *     (`permission-frames.ts`), so an author cannot write an allow phrase that
 *     reads like a deny.
 *   - `described: false` — we cannot describe this reach in our own words. The
 *     row goes MECHANICAL: the tool's name (which we control) plus the verdict
 *     (which we enforce), with the third party's own description available
 *     behind an affordance and clearly attributed. Their prose is evidence,
 *     never our claim.
 *
 * An undescribable capability is rendered EXPLICITLY, never omitted (design
 * H4): a row that is not there reads to a human as "it cannot do that", and
 * understating blast radius is the dangerous direction to be wrong in.
 */
export interface PermissionRow {
  verdict: CapabilityVerdict;
  /** Our own authored clause. Empty string exactly when `described` is false. */
  capability: string;
  /** Opaque display provenance (`rule:web.search`, `mcp:linear.create_issue`). */
  source: string;
  provenance: CapabilityProvenance;
  described: boolean;
  /**
   * The rule behind this row applies to SOME calls and not others — it carries
   * a predicate over the call's arguments.
   *
   * A separate flag from the verdict on purpose. "Asks you first" and "asks you
   * first, in some cases" are different claims about what we enforce, and a
   * reader told the first about a rule that does the second has been promised a
   * gate that is not always there. False for every row with no rule behind it:
   * a catalog, MCP or grant row has no predicate to be conditional on.
   */
  conditional: boolean;
  /**
   * A DISCLOSURE, not a gate — `verdict` is the gate that decides whether the
   * call happens at all, and this is a separate claim about what happens
   * when it does. A row is routinely `allow` AND `spends` at the same time
   * (that is `web_search`): the call goes through, and it costs money every
   * time it does.
   *
   * EVERY declared effect, not the first one. A single-valued field made the
   * row pick which true thing to say, and `web_extract` is the call that made
   * that a lie — it spends money AND it hands data to a third party, and the
   * outward half went undisclosed because the field had room for only the
   * convenient truth (TASK-330). A renderer draws each member; dropping one
   * is understating reach, which is the one direction design H4 forbids.
   *
   * `[]` means nobody classified this tool's effect, which is the honest
   * answer for a rule that predates TASK-263 or a catalog/MCP row with no
   * rule behind it — it is NOT a claim that the call is free or has no effect
   * beyond AX. Never null: the empty array is the only spelling of the gap.
   */
  effect: CapabilityEffect[];
  /** `described: false` only — what we DO control: the tool's own name. */
  mechanicalLabel: string | null;
  /** `described: false` only — the third party's words, fenced and attributed. */
  theirDescription: string | null;
  /** `described: false` only — who wrote them ("linear"). Fenced. */
  theirName: string | null;
}

/**
 * What a "Granted by you" row points back at, so the revoke control can undo
 * exactly the grant the row describes.
 *
 * The client NEVER builds one of these — it echoes back the object the server
 * handed it. That is why there is no id to parse and no string to split: a
 * revoke that had to re-derive its target from a display string is a revoke
 * that can target the wrong thing.
 */
export type GrantRef =
  | { grant: 'site'; host: string }
  | {
      grant: 'approved-capability';
      capKind: 'host' | 'slot' | 'npm' | 'pypi' | 'mcp';
      value: string;
      /** Exactly one of these is non-null — the grant's subject. */
      skillId: string | null;
      connectorId: string | null;
    };

/**
 * One row of "Granted by you" — design §4.3.4.
 *
 * A separate group from the built-in rules, because this is the group a person
 * can act on and the one they are most likely to have forgotten they created.
 *
 * `action` is OURS (authored, one of a fixed set) and `label` is THE THING
 * (a hostname, a package name, a saved-key name) — mechanical, fenced, and
 * rendered as data rather than folded into our sentence. Keeping them apart is
 * what stops a grant value from ever reading as our prose.
 */
export interface GrantRow {
  ref: GrantRef;
  /** Always `allow`. A grant you made is a thing the agent may now do alone. */
  verdict: 'allow';
  /** Our authored verb phrase: "reach", "install the npm package", … */
  action: string;
  /** The granted thing itself. Mechanical and fenced. */
  label: string;
  source: string;
  provenance: 'grant';
  /** ISO, when the grant record carries one. */
  grantedAt: string | null;
  /** What the grant was made FOR, when it has a subject. Fenced. */
  grantedFor: { kind: 'skill' | 'connection'; id: string } | null;
  /**
   * False when this deployment has no writer for that grant kind, or the
   * reader may not take it back: a team agent's site is for its owners and
   * team admins to remove (TASK-1212). The control is then absent rather than
   * present-and-inert: a Revoke button that revokes nothing is worse than no
   * button.
   */
  revocable: boolean;
}

/**
 * One "This week" number — design §4.4.
 *
 * `definition` is the row's WRITTEN definition, shipped alongside the number
 * and shown to the reader. "You overruled it: 1" is the most valuable number on
 * this surface and it is worthless the moment its meaning drifts, so the
 * meaning travels with it instead of living only in a design doc.
 */
export interface CounterRow {
  id: string;
  label: string;
  value: number;
  definition: string;
}

/**
 * How one of this surface's reads went.
 *
 * On this surface an empty array is a CLAIM, so "nothing" is not one state.
 * `unavailable` means this deployment has no producer for that read at all;
 * `failed` means it has one and we could not read it. Both are answers a human
 * can act on; a bare `[]` standing in for either is a quiet lie.
 *
 * Deliberately NOT named `Rail*`. It started on the rail's three blocks and
 * the detail panel's approval read needed exactly the same three answers — a
 * `Rail`-prefixed name on a field that is not a rail section is how a second,
 * identical copy of this union gets written six weeks from now.
 */
export type WorkspaceReadStatus = 'ok' | 'unavailable' | 'failed';

/** The "Right now" line — see `@ax/agent-activity`'s `AgentActivity`. */
export interface RailActivity {
  phrase: string;
  counter: { done: number; total: number; unit: string } | null;
  startedAt: string;
  /**
   * The step stream went quiet long enough that `phrase` stopped being a claim
   * about the present. When true, `phrase` is the system's own replacement line
   * and the counter is gone — a counter frozen at 29 of 41 is a claim that
   * stopped being true.
   */
  stale: boolean;
  /** Which tier produced the phrase. Debugging only; nothing renders it. */
  source: 'declared' | 'tool' | 'trigger';
}

/** `GET /api/workspace/agents/:agentId/rail`. */
export interface AgentRailData {
  activity: { status: WorkspaceReadStatus; activity: RailActivity | null };
  permissions: {
    status: WorkspaceReadStatus;
    rows: PermissionRow[];
    /**
     * True when at least one source of reach could not be read, so this list is
     * known-incomplete. H4 again: a short list must never be allowed to read as
     * a short leash, so the surface says so out loud.
     */
    incomplete: boolean;
    /**
     * True when the agent carries NO tool allow-list — the wildcard scope every
     * bootstrapped personal agent gets. Its reach is then whatever this
     * deployment has installed, present and future, and the list below is a
     * snapshot of that rather than a boundary.
     *
     * Deliberately a separate flag from `incomplete`. "We could not read one of
     * the sources" and "there is no restriction to read" are different facts, a
     * reader needs to be told which, and one boolean carrying both would be a
     * banner that means two things.
     */
    unrestrictedTools: boolean;
  };
  grants: {
    status: WorkspaceReadStatus;
    rows: GrantRow[];
    incomplete: boolean;
    /**
     * True on a team agent (TASK-1212). Its allowed sites are the agent's,
     * whoever on the team added them, and every member's runs reach each one,
     * so the group is the team's as well as the reader's. The
     * approved-capability rows beside them are still the reader's own.
     */
    shared: boolean;
  };
  counters: {
    status: WorkspaceReadStatus;
    rows: CounterRow[];
    /** How many days back the numbers cover. */
    windowDays: number;
  };
}

/**
 * One file in the thread — one the person attached to a message, or one the
 * agent published — as the transcript remembers it (TASK-424).
 *
 * This is the user's own record of what they sent, so it is carried on the
 * message rather than derived at render time: the walk found a turn whose image
 * reached the model and left NOTHING on screen, which made the agent look like
 * it was describing a picture nobody had sent.
 *
 * `attachmentId` is what `GET /api/files` takes, together with the
 * conversation the file belongs to. It is opaque: the client only hands it
 * back, never parses it. `displayName` is the stored `filename` — the person's
 * own name for the file, or a name the agent chose — and is untrusted text.
 *
 * `attachmentId` is `null` in exactly one case — the live frame, between the
 * composer handing the message over and the next read bringing back the
 * committed copy. The name and type are known from the person's own pick in
 * that window, and a chip that names the file is the honest thing to draw;
 * the thumbnail arrives with the id on the next read. Null is therefore
 * "no download URL yet", never "no attachment" — the renderer must still show
 * the name.
 *
 * The second place `attachmentId` is `null` is a file the agent left in its own
 * files (TASK-1012). Then `agentFilePath` is set: the file's key relative to the
 * agent's files root, the same key the Files tab uses. It is RAW and is never
 * rendered (`displayName` is the fenced label); the client only encodes it into
 * the conversation-scoped download URL, and the host derives the agent from the
 * conversation. Exactly one of `attachmentId` / `agentFilePath` addresses the
 * download.
 */
export interface ThreadAttachment {
  attachmentId: string | null;
  agentFilePath?: string;
  displayName: string;
  mediaType: string;
  sizeBytes?: number;
}

/** An inline visual the agent showed with `show_visual` (id + fenced labels only; the HTML is fetched separately). */
export interface ThreadVisual {
  artifactId: string;
  title: string;
  summary: string;
}

/** A published artifact, drawn as a card in the turn that published it. */
export interface ThreadArtifact {
  artifactId: string;
  version: number;
  title: string;
  kind: z.infer<typeof ArtifactKindSchema>;
  /** Uppercase, no dot: "PDF". */
  extension: string;
}

export type ThreadMessage =
  | {
      kind: 'agent';
      id: string;
      text: string;
      /**
       * An ISO-8601 instant, the same vocabulary `ActivityEvent.at` uses
       * (TASK-435) — the client formats it, the server never does (see that
       * type's doc comment for why: "a display string is a rendering
       * decision, and rendering decisions do not belong on the wire"). The
       * empty string means "no committed instant": the server gives a reply its
       * `createdAt` when the turn commits, so a LIVE one has none yet, and one
       * that broke off never got one. Which of the two it is, this doesn't say
       * (`AgentConversation`'s `isAtWork` does). A renderer must draw no clock
       * at all for it rather than a clock reading midnight-UTC-epoch or an
       * empty row.
       */
      at: string;
      /**
       * The recalled statements explicitly selected with `memory_use` during
       * this answer's exchange. A snapshot of supporting evidence, not a re-query;
       * `closedSince` marks one that has been closed since. Absent when the
       * model recalled nothing (or nothing could be attributed to this answer).
       */
      memoryUsed?: MemoryUsed;
      /**
       * What this answer's exchange saved, fixed or forgot in memory, in the
       * order it happened. Absent when it changed nothing.
       */
      memoryChanged?: MemoryChanged[];
      /** Files published by this turn, persisted with the conversation. */
      attachments?: readonly ThreadAttachment[];
      /** Visuals shown by this turn's `show_visual` calls; absent when none. */
      visuals?: readonly ThreadVisual[];
      /** Artifacts published by this turn — cards that open the viewer. */
      artifacts?: readonly ThreadArtifact[];
    }
  | {
      kind: 'user';
      id: string;
      /** What they typed. */
      text: string;
      /**
       * All the agent got, when that is more: the line that asks for the skills
       * they picked is above it (`lib/skill-line.ts`).
       */
      asSent?: string;
      /**
       * Files this message carried. Omitted / empty on the overwhelming
       * majority of turns — a plain text message is byte-identical to before.
       */
      attachments?: readonly ThreadAttachment[];
    }
  | {
      kind: 'steps';
      id: string;
      text: string;
      /** See `at` on the `agent` variant above — same field, same rule. */
      at: string;
      stepsLabel: string;
      steps: WorkspaceStep[];
      attachments?: readonly ThreadAttachment[];
      /** See `memoryUsed` on the `agent` variant above — same field, same rule. */
      memoryUsed?: MemoryUsed;
      /** See `memoryChanged` on the `agent` variant above — same field, same rule. */
      memoryChanged?: MemoryChanged[];
    }
  | { kind: 'approval'; id: string; decisionId: string }
  | { kind: 'status'; id: string; text: string }
  /**
   * A turn that ended badly, replayed from the durable record (TASK-498).
   *
   * THIS IS THE RELOAD HALF OF FAULT A, and before this card there wasn't one.
   * `chat:turn-error` has been persisted as a host-only display event since
   * TASK-66, and `conversations:get` has projected it onto `displayEvents`
   * ever since — but NOTHING in the repo read that field. So a turn that died
   * flipped the live surface out of "Thinking…" and then vanished completely
   * on the next read: the person's message sat alone, and the failure looked
   * like a reply that had simply never been asked for.
   *
   * `reason` IS A STABLE CODE AND NEVER PROSE — the same backend-agnostic
   * vocabulary the SSE `error` frame carries (`chat-run-timeout`,
   * `dev-service-failed`, …), wired the way `phase` is: the wire says what
   * happened, the client says it in words. `turnErrorText`
   * (`@ax/core/turn-error-text`) owns the wording for the live frame and this
   * row alike, so a reloaded failure cannot word itself differently from the
   * live one it replaces.
   *
   * `detail` is the optional TASK-160 author-facing line underneath —
   * untrusted text, bounded and sanitized server-side, rendered as a plain
   * text node and never as markup.
   */
  | {
      kind: 'error';
      id: string;
      reason: string;
      detail?: string;
      /** See `at` on the `agent` variant above — same field, same rule. */
      at: string;
    }
  /** The compaction summarize rung, surfaced. */
  /**
   * Compaction's summarize rung, surfaced. NOTHING PRODUCES THIS TODAY: the
   * rung-3 summarizer rewrites the transcript rather than recording how many
   * turns it swallowed, so the host has no count to report and the route never
   * emits a fold. The renderer is kept because the variant is real and the
   * moment compaction records a count this is where it lands — but until then
   * the honest number of folded turns is "unknown", not zero, which is why the
   * prototype's `0 messages folded` marker was deleted rather than defaulted.
   *
   * `approval` NOW HAS A PRODUCER (AW-11): `GET /api/workspace/agents/:id`
   * appends one message per still-open decision on the conversation it read,
   * so the in-thread card is the same row the Today queue shows rather than a
   * second copy of it. `steps` GOT ONE TOO (TASK-352): `lib/workspace-steps.ts`
   * shapes it for the reload path (`buildThread`) and the live stream
   * (`AgentView`) alike. `error` GOT ONE IN TASK-498: `buildThread` now reads
   * the persisted `turn-error` display events off `conversations:get` and
   * interleaves them with the turns. `status` (AW-8) is the one still
   * waiting, and `fold` above. `stopped` (below) HAS A PRODUCER (TASK-688):
   * `AgentView` appends it client-side after a Stop. This
   * list is meant to be exhaustive — if you add a producer, say so here,
   * because the next card scoped off this comment will believe it.
   */
  | { kind: 'fold'; id: string; text: string }
  /**
   * "You stopped this reply" (TASK-688). CLIENT-ONLY: the server never sends
   * one and nothing persists it. `AgentView` appends it to the end of the live
   * thread after a turn ended because the person pressed Stop, and drops it on
   * their next message, an agent switch, or a change of conversation. That is
   * its whole lifetime, which is why it is not a display-event kind: a
   * persisted "Stopped" marker (a new display-event kind plus a turn-end
   * reason) was cut from TASK-688 as more machinery than the moment earns.
   *
   * A deliberate stop is not a failure, so this is NOT an `error` row —
   * different register, no reason code, no retry. `text` is the authored
   * sentence, produced by the one place that makes this row (as `status`'s is).
   * Thread find does not index it: like `status` it is chrome, not something
   * anyone said.
   */
  | { kind: 'stopped'; id: string; text: string };

/**
 * The human's memory tier: `rules`, verbatim, always injected, safe to
 * hand-edit. (There was a second scope, `learned` — the agent's consolidated
 * docs — whose only provider, @ax/memory-strata, was deleted in TASK-608.)
 */
export interface MemoryDoc {
  name: string;
  scope: 'rules';
  body: string;
}

/**
 * How the Memory tab's rules read went — status first, doc second.
 *
 * `MemoryDoc[]` on its own could not carry this, and the gap was a live bug
 * (TASK-417). On a deployment with no memory plugin loaded at all, the server
 * answered `[]` and the tab drew two different lies out of it: the agent's half
 * rendered "Nothing yet", which is a claim about the agent, and the human's
 * half offered "try again in a moment", which is a promise nothing can keep —
 * there is no backend to come back. An empty array is a CLAIM on this surface;
 * see `WorkspaceReadStatus` for the same argument made once for the rail.
 *
 * THE SHAPE IS `{ status, payload }`, FLAT, and deliberately not a
 * discriminated union. A union would make `ok`-with-no-doc unrepresentable,
 * which is tempting — but every other read on this surface (`activity`,
 * `permissions`, `grants`, `counters` on `AgentRailData`) is flat, and one
 * union in the middle of four flat siblings costs more in surprise than it
 * buys in precision. `readMemory` sets `doc` on every `ok`, so the impossible
 * pair is a contract the producer keeps rather than one the type enforces, and
 * `AgentInstructions` still handles it defensively — see the comment at that call
 * site for which of the three it picks and why.
 *
 * So: `rules.doc` is non-null whenever `rules.status === 'ok'`, and the editor
 * appears only over storage we actually read.
 */
export interface AgentMemoryRead {
  rules: { status: WorkspaceReadStatus; doc: MemoryDoc | null };
  factsAvailable?: boolean;
  factsVisibility?: 'personal' | 'team';
  /**
   * Present only when the memory engine reports that it has stopped learning
   * new facts for this user (their last extraction had no model key to run
   * on). Absent means "not known to be paused", not "definitely fine".
   */
  factsExtraction?: 'paused';
}

export interface FactMemoryStatement {
  id: string;
  about: string;
  relation: string;
  value: string;
  when: string;
  until?: string;
  kind?: string;
  slot?: string;
  closedBy?: string;
  /**
   * `retracted` (TASK-624) is a closed row that was never right, as a person
   * told the agent: a mistake, not something that used to be true.
   * `forgotten` is a plain Forget; `replaced` is a row a newer one closed.
   */
  closure?: 'replaced' | 'forgotten' | 'retracted';
  whenText?: string;
  aboutText?: string;
  /**
   * Who saved a row that was not extracted from a conversation — a
   * READ-ONLY coarsening of the engine's provenance for display (TASK-526).
   * `person` = a human wrote or edited it; `agent` = the agent's own
   * `memory_note`. Absent for extracted rows and unknown provenance.
   */
  savedBy?: 'person' | 'agent';
  /**
   * The id of the turn this row was extracted from (TASK-626) — the person's
   * message OR the agent's reply (TASK-642: the rail reads which from the
   * turn, never from `about`) — the same id the thread keys that message
   * on, so the rail's "What I
   * learned in this chat" block can point back at it. Opaque; only compared,
   * never parsed. Absent on rows not extracted from a turn.
   */
  sourceTurnId?: string;
}

/**
 * One of the "Memories used" under an answer (TASK-628): the row
 * as `memory_recall` rendered it for the model at the time, plus its CURRENT
 * closure when it has been closed since (absent = still in effect, or not
 * determinable).
 */
export interface MemoryUsedStatement extends FactMemoryStatement {
  closedSince?: 'replaced' | 'forgotten' | 'retracted';
}

/** What "Memories used" under an answer draws (TASK-628). */
export interface MemoryUsed {
  statements: MemoryUsedStatement[];
  visibility?: 'personal' | 'team';
}

/** One thing a reply changed in memory. */
export interface MemoryChanged {
  /** The same in each read of the chat. */
  id: string;
  kind: 'saved' | 'fixed' | 'forgot';
  /** What was there: one row for `fixed`, one or more for `forgot`, none for `saved`. */
  before: MemoryUsedStatement[];
  /** What is there now: `saved` and `fixed`. */
  after?: MemoryUsedStatement;
  /** It was taken back. */
  undone?: true;
  /** It changed again since, or is gone: Undo would do nothing. */
  final?: true;
}

/** One new memory that a correction saved, and the ones it took the place of. */
export interface CorrectedMemory {
  id: string;
  value: string;
  replaced: string[];
}

/** Whether this is what a correction saved, with every id its Undo needs. */
export function areCorrectedMemories(v: unknown): v is CorrectedMemory[] {
  const isId = (id: unknown) => typeof id === 'string' && id.trim() !== '';
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.every((one: Partial<CorrectedMemory> | null) => {
      const replaced: unknown = one?.replaced;
      return isId(one?.id) && typeof one?.value === 'string' && Array.isArray(replaced) && replaced.length > 0 && replaced.every(isId);
    })
  );
}

export interface FactMemoryPage {
  statements: FactMemoryStatement[];
  degraded: string[];
  visibility?: 'personal' | 'team';
}

/** One memory on the Memory pages, as `memory:pages` sends it. */
export interface PageMemory {
  id: string;
  /** Who or what it is about, as one reads it. */
  aboutText: string;
  relation: string;
  value: string;
  when: string;
  savedBy?: 'person' | 'agent';
}

/**
 * What an agent knows, by topic and by thing (`GET …/memory/pages`).
 *
 * The names and the sentences are a model's words about what people said:
 * text to show, never markup, an address or a line in a log.
 */
export interface MemoryPages {
  /** More than one person can read this memory. */
  shared: boolean;
  canChange: boolean;
  sorting: 'idle' | 'working' | 'stopped';
  /** How many memories there are, and how many of them are still to be sorted: not those that a pass leaves out. */
  total: number;
  unsorted: number;
  topics: {
    id: string;
    name: string;
    things: {
      id: string;
      name: string;
      /** Finished. These come last. */
      over: boolean;
      /** At least one memory each. Without a `text`: a memory shown as it is. */
      sentences: { text?: string; memories: PageMemory[] }[];
      more: PageMemory[];
    }[];
    /** What the agent said itself, about any thing in this topic, listed or not. */
    told: PageMemory[];
  }[];
  /** The other topics this memory could have. Their pages are empty, and somebody can still be on one, or come back to it. */
  emptyTopics: { id: string; name: string }[];
  /**
   * What was forgotten in the last 30 days, newest first. Empty when the person
   * can't change this memory. `thing`: all of it. `text`: a sentence. `memory`:
   * one that was on a page. None of them: one that never was. `ids`, at least
   * one, is what `unforgetMemory` takes.
   */
  forgotten: { at: string; ids: string[]; thing?: string; text?: string; memory?: PageMemory }[];
}

/**
 * One child of a directory in the agent's files — its cwd and HOME, where a
 * deliverable lands when nobody said where.
 *
 * The two fields are NOT the same field twice:
 *   - `path` is the raw key, already joined onto its parent by the server, and
 *     it is what goes back on the wire to open the entry. Opaque, never
 *     rendered.
 *   - `name` is the fenced label, and the only one of the two ever drawn. A
 *     filename is agent-authored text and a file list is the classic
 *     Trojan-source surface.
 */
export interface UserFileEntry {
  path: string;
  name: string;
  kind: 'file' | 'dir';
}

/**
 * One answer from the agent's files: a directory's children, or a file's text.
 *
 * Discriminated because a tree navigator does not know which it clicked until
 * the server says so — the backing hook answers per PATH, not per kind.
 */
export type UserFilesAnswer =
  | {
      kind: 'dir';
      /** The raw key this answers for. `''` is the root. */
      path: string;
      name: string;
      entries: UserFileEntry[];
      /** `true` when the directory holds more children than one response carries. */
      truncated: boolean;
    }
  | {
      kind: 'file';
      path: string;
      name: string;
      body: string | null;
      clipped: 'binary' | 'too-large' | null;
    };

/**
 * One row in the rail's "Previous conversations" list — a pointer, not a copy.
 *
 * There is deliberately no `msgs` and no `folded`:
 *
 *   - the transcript is fetched on demand, by re-reading
 *     `GET /api/workspace/agents/:agentId?conversationId=<id>`. Carrying it
 *     inline meant every roster response shipped every past transcript, and
 *     the field that actually shipped was `[]` — an empty array renders as
 *     "this conversation had nothing in it", which is a claim, not an absence.
 *   - `folded` (turns compaction summarised away before this excerpt) had no
 *     producer at all. The rung-3 summarizer REWRITES the transcript rather
 *     than recording how many turns it swallowed, so every row read `0` and
 *     the UI printed "0 messages folded" over a real conversation. It comes
 *     back if and when compaction records that count on the conversation row.
 */
export interface PastConversation {
  id: string;
  title: string;
  /**
   * An ISO-8601 instant, not a formatted string (TASK-435): this used to be
   * `meta`, a `relativeDay(...)` string the SERVER computed in its own
   * timezone. Same defect and same fix as `ThreadMessage.at` above — see
   * `ActivityEvent`'s doc comment for the rule both are following. The
   * renderer turns this into "Today 10:02 AM" / "Mon 10:02 AM" through
   * `formatTimestamp` (`@project-ax/ui`), run on the reader's clock.
   */
  lastActivityAt: string;
}

/**
 * How long an approve/dismiss can be taken back — the SURFACE's half of it:
 * how long the undo affordance stays on screen, counted from the server's
 * `resolvedAt`.
 *
 * `@ax/decisions` owns the ENFORCING twin, and the two numbers agreeing is not
 * what makes this correct. The server refuses a late undo whatever this
 * constant says, and it also tells us up front whether a given row can be taken
 * back at all (`Decision.undoable`). This value only decides when the button
 * stops being offered — if it ever drifted, the failure is a button that lingers
 * a second too long and is politely refused, not an undo that silently does
 * nothing.
 */
export const UNDO_WINDOW_MS = 10_000;

/**
 * How long a decision that has just been resolved stays on screen as its own
 * receipt — on Today AND in the agent's thread.
 *
 * Long enough that the receipt lands where the person was looking and, for the
 * ten seconds that matter (`UNDO_WINDOW_MS`), that Undo is still under their
 * cursor rather than somewhere in the Activity feed. Deliberately longer than
 * the undo window: a receipt that vanished the instant its Undo expired would
 * reflow the page under the reader for no reason.
 */
export const JUST_RESOLVED_MS = 60_000;

/**
 * True for a resolved row that is still drawn as its own receipt: for as long
 * as its call is on its way (`outcomePending`, which says "We'll update this
 * when it's done"), and then for `JUST_RESOLVED_MS` from the yes or from the
 * outcome, whichever this page saw last.
 *
 * ONE predicate for two jobs (TASK-509): Today uses it to pick which resolved
 * rows to draw as receipts, and the queue uses it to decide which resolved rows
 * survive a re-read that no longer lists them. Two copies of the rule would be
 * two surfaces disagreeing about the same receipt — which is the bug.
 */
export function isJustResolved(
  d: Pick<Decision, 'status' | 'resolvedAt' | 'outcomePending' | 'outcomeSeenAt'>,
  now: number,
): boolean {
  if (isOpenDecision(d) || d.resolvedAt === null) return false;
  return (
    d.outcomePending === true ||
    now - Date.parse(d.outcomeSeenAt ?? d.resolvedAt) < JUST_RESOLVED_MS
  );
}

/**
 * The rail's "Other abilities" switches (TASK-738, connectors-rail slice 5).
 *
 * Three product words, never tool names: the server owns the mapping onto
 * `web_search` / `web_extract` / `Bash`, so a browser can only ever name one
 * of these three and never an arbitrary tool key.
 */
export const AGENT_ABILITIES = ['webSearch', 'readPages', 'runCode'] as const;
export type AgentAbility = (typeof AGENT_ABILITIES)[number];

/**
 * `true` = the person has not switched it off. That is NOT a promise the tool
 * runs unasked: a switch can only tighten, so "on" means "whatever this
 * deployment's own rules say" (reading a web page still asks first, say).
 */
export type AgentAbilities = Record<AgentAbility, boolean>;

/** `GET` and `PUT /api/workspace/agents/:agentId/abilities` answer this. */
export interface AgentAbilitiesRead {
  abilities: AgentAbilities;
}

/** The `PUT` body: one switch at a time. */
export interface AgentAbilityWrite {
  ability: AgentAbility;
  enabled: boolean;
}

/**
 * Where a connector in an agent's list comes from (TASK-739, connectors-rail
 * slice 6). Removing one does different things per source — an `attached` one
 * is detached, a `legacy-owned` one is excluded from THIS agent only — so the
 * server keeps the word and the browser never decides it.
 */
export type AgentConnectorSource = 'attached' | 'legacy-owned';

/**
 * A connector's health on the rail (TASK-741, connectors-rail slice 8), read
 * from stored state only — rendering the list never probes a connector.
 *
 *   - `needs-reconnect` — the sign-in was rejected or expired (fix: Sign in
 *     again).
 *   - `needs-sign-in` (TASK-795) — nobody this caller's use would reach has
 *     signed in to it / added its key yet: no credential resolves along the
 *     vault's lookup order for (caller, agent). A presence read, never a
 *     token refresh. Fix: the row's {@link AgentConnectorSetup} action.
 *   - `unreachable` — the last check could not reach it. Nothing to click:
 *     the next check (a session, or the details view) tries again.
 *   - `not-loaded` (TASK-745) — a session on this agent would open without
 *     some of its servers, because of how the connector is set up. Signing in
 *     again does not fix that; editing the connector does.
 *   - `ok` — nothing stored says otherwise (including "never checked").
 */
export type AgentConnectorHealth =
  | 'ok'
  | 'needs-reconnect'
  | 'needs-sign-in'
  | 'unreachable'
  | 'not-loaded';

/**
 * TASK-795 — the setup a `needs-sign-in` row offers.
 *
 *   - `sign-in` — a sign-in slot (OAuth) has no credential: **Sign in again**
 *     (the connector is already on the agent).
 *   - `add-key` — only the agent's own key slots are missing, and this caller
 *     may choose the agent's account: **Add key** (`PUT …/key`). Slice 3 — an
 *     OAuth connector that also declares a header key gets it after its
 *     sign-in.
 *   - `ask-admin` — only the company key of a workspace connector is missing:
 *     nothing to click here (an agent key can't stand in for it); a workspace
 *     admin adds it in Admin › Connectors.
 *   - `ask-owner` (TASK-798) — a sign-in or key is missing on a TEAM agent and
 *     this caller may not choose its account (only an admin of the owning
 *     team may, {@link AgentConnectorsRead.sharedCredentials} — a workspace
 *     admin who is not one gets `ask-owner` too): nothing to click, "Ask the
 *     agent’s owner to set it up".
 */
export type AgentConnectorSetup = 'sign-in' | 'add-key' | 'ask-admin' | 'ask-owner';

/**
 * Slice 4 — the account an agent's sign-in to a connector is, and who signed
 * in. Every field is `null` when nothing was recorded (a sign-in from before
 * slice 4 recorded nothing).
 */
export interface AgentConnectorSignedIn {
  /**
   * The account the provider says the agent signed in as (an email, a
   * username…). UNTRUSTED provider text, sanitized server-side: render it as
   * a text node only. Display only — never an access decision.
   */
  account: string | null;
  /** Who signed in: their display name, else email; `null` when unknown. */
  byName: string | null;
  /** The viewer is the person who signed in. */
  byYou: boolean;
  /** When (ISO 8601), or `null`. */
  at: string | null;
}

export interface AgentConnectorRow {
  id: string;
  name: string;
  source: AgentConnectorSource;
  /** The caller may open this connector's editor. */
  editable: boolean;
  health: AgentConnectorHealth;
  /**
   * TASK-756 — present (true) when `health` is `needs-reconnect`, the agent
   * is a TEAM agent, and the expired sign-in is the agent's (used by every
   * member), so one team admin signing in again fixes it for all. Never set
   * on a personal agent: its agent sign-in has no team, so it reads as the
   * plain expired state.
   */
  sharedSignIn?: true;
  /** TASK-795 — present iff `health` is `needs-sign-in`. */
  setup?: AgentConnectorSetup;
  /**
   * Slice 4 — present iff the agent holds a sign-in for this connector. Every
   * viewer of the agent gets it, a team agent's members included: they see
   * who the agent acts as.
   */
  signedIn?: AgentConnectorSignedIn;
  /**
   * The caller may remove it from this agent. Since TASK-798 this is the
   * agent-wide {@link AgentConnectorsRead.manageable} answer for every row
   * (attached or legacy-owned alike); the server still decides on the DELETE.
   */
  removable: boolean;
}

/** `GET /api/workspace/agents/:agentId/connectors` answers this. */
export interface AgentConnectorsRead {
  connectors: AgentConnectorRow[];
  /**
   * The agent is a team agent: signing a connector in again on it lets
   * everyone who uses the agent act as the signer, so Sign in again asks
   * first.
   */
  shared: boolean;
  /**
   * TASK-798 — the caller may add and remove this agent's connectors.
   * Always true for a personal agent's owner and for a workspace admin; on a
   * team agent otherwise only for its owner (a team admin). False also when
   * the answer could not be read — the server decides again on every write.
   * Since TASK-813 it no longer covers signing in ON a team agent: that is
   * {@link sharedCredentials}.
   */
  manageable: boolean;
  /**
   * TASK-813 — on a TEAM agent, the caller may choose the account it acts as
   * (sign in, add its key): only an admin of the team that owns the agent —
   * a workspace admin who is not one is refused like any member. Always false
   * on a personal agent: there the owner chooses, and the rail reads
   * "personal agent" as that (`canSetAccount`). False when the answer could
   * not be read; the server decides again on every write.
   */
  sharedCredentials: boolean;
  /**
   * TASK-761 — false when this agent's runner is not given connector tools
   * at all (a runner that doesn't load connectors: an allow-list in
   * `runnerLoadsConnectors`). The tab then says so and offers no Add, so
   * nobody sets up access that can't apply.
   */
  connectorsSupported: boolean;
}

/** `POST /api/workspace/agents/:agentId/connectors {connectorId}` answers this. */
export interface AgentConnectorAttached {
  attached: true;
  /** false = it was already attached. */
  changed: boolean;
}

/**
 * `DELETE /api/workspace/agents/:agentId/connectors/:connectorId`.
 * `cleanup: 'partial'` = the connector is gone from the agent, but a per-tool
 * choice or an approved access it held could not be cleared just now.
 */
export interface AgentConnectorRemoved {
  removed: true;
  cleanup: 'complete' | 'partial';
}

/**
 * Allow = runs on its own; hold = asks first; deny = never runs. The same
 * three words `@ax/tool-policy` stores (TASK-742, connectors-rail slice 9).
 */
export type AgentToolVerdict = 'allow' | 'hold' | 'deny';

/** Whose access the connector acts with: the caller's own, or the workspace's. */
export type AgentConnectorAccess = 'personal' | 'workspace';

/**
 * One tool in a connector's details view.
 *
 * `title` / `description` are the connector SERVER's own words — untrusted,
 * fenced and clamped server-side, and rendered as plain text only. `readOnly`
 * / `outward` are its self-described hints: they choose the group a row sits
 * in, never what it may do.
 *
 * `verdict` is what the agent gets for this tool right now (the strictest of
 * its own choice and the admin's ceiling). `ceiling` is the loosest choice the
 * person may pick: anything looser is refused by the store.
 */
export interface AgentConnectorTool {
  toolKey: string;
  title: string;
  description: string;
  readOnly: boolean | null;
  outward: boolean | null;
  verdict: AgentToolVerdict;
  ceiling: AgentToolVerdict;
}

/** `GET /api/workspace/agents/:agentId/connectors/:connectorId/tools`. */
export interface AgentConnectorToolsRead {
  connector: { id: string; name: string; access: AgentConnectorAccess };
  /** Whether the connector answered when we asked for its tool list. */
  status: 'ok' | 'unreachable' | 'needs-auth' | 'unknown';
  checkedAt: string | null;
  /** Part of this connector cannot be listed from here, so tools may be missing. */
  possiblyIncomplete: boolean;
  tools: AgentConnectorTool[];
}

/** `PUT /api/workspace/agents/:agentId/connectors/:connectorId/tool-verdicts` body. */
export interface AgentToolVerdictWrite {
  toolKey: string;
  verdict: AgentToolVerdict;
}

/** …and its answer: the store's re-read state for that one tool. */
/**
 * The answer to a tool-verdict PUT. Normally the store's re-read state for
 * that one tool. `unconfirmed` (TASK-757): the store accepted the write but the
 * read-back failed, so `verdict` is what was written and there is no ceiling
 * to report — the screen keeps the one it already has and says to reload.
 */
export type AgentToolVerdictSaved =
  | {
      tool: { toolKey: string; verdict: AgentToolVerdict; ceiling: AgentToolVerdict };
      unconfirmed?: never;
    }
  | {
      tool: { toolKey: string; verdict: AgentToolVerdict };
      unconfirmed: true;
    };

/**
 * TASK-952. One number the agent read at a check-in, with its label: the
 * agent's reading, never a measure the host computed or checked. The server
 * fenced `label` to one line of at most ROUTINE_READING_LABEL_MAX_CHARS (40)
 * code points; a reading whose label fenced to nothing, or whose value wasn't
 * a finite number, didn't cross.
 */
export interface TaskReading {
  label: string;
  value: number;
}

/** A task's latest report, as the Tasks page and Today show it (TASK-909, TASK-933). The agent wrote `update` and `ask`; the server fenced each to one line of at most 500 code points, or null when nothing legible survived. */
export interface TaskRowReport {
  status: RoutineReportStatus;
  update: string | null;
  /**
   * What the agent asked the person, or null (TASK-933: Today draws it).
   * Agent-written; the server fenced it to one line of at most
   * ROUTINE_REPORT_ASK_MAX_CHARS (500) code points, null when nothing legible survived.
   */
  ask: string | null;
  /** The reading this report sent, or null (TASK-952). */
  reading: TaskReading | null;
  /**
   * TASK-950. This report said the "get-done" task is finished, and nobody has
   * marked it done or said Not yet since. The agent's claim, one flag the
   * server worked out: the person decides.
   */
  doneClaimed: boolean;
  reportedAt: string;
}

/**
 * A task whose latest check-ins left no report (TASK-930). Host-written: a
 * count, a closed reason code, an instant and a flag, no agent-written text.
 * `at` is when the latest missed check-in started, ISO.
 */
export interface TaskNoRecentUpdate {
  inARow: number;
  reason: CheckInMiss;
  at: string;
  autoPaused: boolean;
}

/** How many of a "get-done" task's steps are done (TASK-948). Counts only: no step's text crosses on the list. */
export interface TaskStepCounts {
  done: number;
  total: number;
}

/**
 * TASK-951. A "get-done" task's finish date and the whole days left to it. `date` is the
 * person's `YYYY-MM-DD`; `daysLeft` is counted on the host in the TASK's time zone (its
 * schedule's, else its active hours', else the zone the person set the date from, else
 * UTC; TASK-955), not the reader's, so the page, the row and the check-in's brief agree:
 * 0 on the day, negative after. A count, not a display string; the page words it. The
 * zone itself never crosses.
 */
export interface TaskFinishBy {
  date: string;
  daysLeft: number;
}

/** `PUT /api/workspace/tasks/:agentId/:routineId/finish-by`'s answer (TASK-951). */
export interface TaskFinishByResponse {
  finishBy: TaskFinishBy | null;
}

/** One row of `GET /api/workspace/tasks`: a task the caller owns, on an agent they can see. `task` is null until its first report. */
export interface TaskRow {
  agentId: string;
  agentName: string;
  routineId: string;
  name: string;
  enabled: boolean;
  /** TASK-948. The server reads a kind it doesn't know (a newer routines plugin) as `'stay-on-top'`. */
  kind: TaskKind | 'repeat';
  /** Host run state, only for Repeat a job. No report or queued content is synthesized. */
  repeat?: RepeatTaskState;
  /** TASK-948. Null unless the task is `'get-done'`; zero of zero for one with no steps yet. */
  steps: TaskStepCounts | null;
  /** TASK-951. Null unless the task is "get-done" and has a finish date. */
  finishBy: TaskFinishBy | null;
  task: TaskRowReport | null;
  /** Null for a task that has not missed a check-in (TASK-930). */
  noRecentUpdate: TaskNoRecentUpdate | null;
  /** TASK-950. When a person marked the task done, ISO; null while it isn't Done. */
  doneAt: string | null;
  /**
   * TASK-956. Whether the caller may mark this task done: the routines services' `edit` for it,
   * the task page's `permissions.edit`. Only a literal `true` from the view crosses. Today draws
   * Mark done off, saying why, when false; the host still refuses such a press (403).
   */
  canMarkDone: boolean;
}

export interface RepeatTaskState {
  lastRunAt: string | null;
  status: 'ok' | 'silenced' | 'error' | null;
  error: string | null;
  warning: string | null;
  active: number | null;
  waiting: number | null;
  sharedThread: boolean;
  appUpdates: boolean;
}

/** An agent whose tasks couldn't be read, so the page can say so instead of looking complete. */
export interface UnavailableAgent {
  agentId: string;
  agentName: string;
}

export interface TasksResponse {
  tasks: TaskRow[];
  unavailableAgents: UnavailableAgent[];
}

/** Which part of itself an agent changed (TASK-990). A closed set: the words on screen are keyed by it. */
export type SelfChangeSection = 'identity' | 'soul';

/**
 * One thing an agent changed about itself with `update_identity` (TASK-990):
 * who, which section, when. Three fields and nothing the agent wrote — the
 * words Today shows are the host's, picked by `section`.
 */
export interface SelfChange {
  agentId: string;
  section: SelfChangeSection;
  /** ISO 8601. */
  changedAt: string;
}

/** `GET /api/workspace/self-changes`: the caller's own agents, newest first. */
export interface SelfChangesResponse {
  changes: SelfChange[];
}

/**
 * A task's latest report, for its own page (TASK-910). `update`, `ask`,
 * `agentNotes` and the reading's label (TASK-952) are text the agent wrote;
 * the server fenced them before they left it, and the page draws them as
 * plain text.
 */
export interface TaskDetailReport {
  status: RoutineReportStatus;
  update: string | null;
  ask: string | null;
  agentNotes: string | null;
  /** The reading this report sent, or null (TASK-952). */
  reading: TaskReading | null;
  /** TASK-950. This report claimed the task is finished, as on its Tasks row (`TaskRowReport`). */
  doneClaimed: boolean;
  reportedAt: string;
}

/** One check-in in a task's Updates thread. */
export interface TaskUpdate {
  /** When the check-in started, ISO. */
  firedAt: string;
  status: 'ok' | 'silenced' | 'error';
  /** The recorded reason, one fenced line, only when status is 'error'. */
  error: string | null;
  /**
   * What the agent reported at that check-in: `update` and the reading's label
   * (TASK-952) are agent-written and fenced. `reading` is the one that check-in
   * sent, or null.
   */
  report: { status: RoutineReportStatus; update: string | null; reading: TaskReading | null } | null;
  /** The check-in's own conversation, for See what it did (TASK-911). Null when the run recorded none. */
  conversationId: string | null;
}

/**
 * What a reply did about a check-in (TASK-931), as `routines:reply` says it:
 * `started` and `replayed` mean one was accepted, not that it finished;
 * `paused` and `not-allowed` mean none starts.
 */
export type TaskReplyCheckIn = RoutineReplyOutput['checkIn'];

/** One reply in a task's Updates. `text` is the person's, fenced; null when nothing legible survived. */
export interface TaskReply {
  /** When it was sent, ISO. */
  sentAt: string;
  text: string | null;
  /**
   * The caller wrote it. The host reads a task's replies only for its current
   * owner, and only the ones they wrote, so this is true in practice; it is
   * still worked out per reply, so one from anyone else would never read as "You".
   */
  byYou: boolean;
}

/**
 * `POST /api/workspace/tasks/:agentId/:routineId/replies`'s answer (TASK-931),
 * and `…/reopen`'s, Not yet and Reopen (TASK-950).
 */
export interface TaskReplyResponse {
  checkIn: TaskReplyCheckIn;
}

/** `POST /api/workspace/tasks/:agentId/:routineId/complete`'s answer (TASK-950). */
export interface TaskCompleteResponse {
  done: true;
}

/**
 * `POST /api/workspace/tasks/:agentId/:routineId/steps`'s answer (TASK-949):
 * the task's steps after the change, each built exactly as the task page's
 * own read builds it, and how many of the change's ops were skipped (a step
 * that was gone, an add past 50 or one already listed).
 */
export interface TaskStepsResponse {
  steps: TaskStep[];
  skipped: number;
}

/** `POST /api/workspace/tasks/:agentId/:routineId/duplicate`'s answer (TASK-953): the copy's id, which the page opens. */
export interface TaskDuplicateResponse {
  routineId: string;
}

/**
 * One step on a task's page (TASK-948). `text` is agent- or person-written,
 * fenced to one line; null when nothing legible survived. `id` is an opaque
 * host id, never drawn: a change to the step names it (TASK-949). `byAgent`
 * comes from the host-set author, and anything but a person reads as the
 * agent's.
 */
export interface TaskStep {
  id: string;
  text: string | null;
  done: boolean;
  byAgent: boolean;
}

/** Everything a task's own page shows (TASK-910). */
export interface TaskDetail {
  /** Saved app-update timing only. Private addresses and signing secrets never cross this view. */
  appUpdates?: { respondWithin: string | null };
  agentName: string;
  name: string;
  /** TASK-948. The server reads a kind it doesn't know (a newer routines plugin) as `'stay-on-top'`. */
  kind: TaskKind | 'repeat';
  repeat?: RepeatTaskState;
  enabled: boolean;
  /** Check now's and Pause/Resume's `expectedRevision`. */
  revision: string;
  /** fire: start a check-in. stop: pause. edit: resume, and copy the task (TASK-953). As the routines services decide them. */
  permissions: { fire: boolean; stop: boolean; edit: boolean };
  /** The words after "checks in", or null. */
  schedule: string | null;
  /** When the next check-in is due, ISO; null when paused. */
  nextCheckAt: string | null;
  /** The person-written brief, fenced. */
  brief: { promptBody: string | null; goodWhen: string | null };
  task: TaskDetailReport | null;
  /** A "get-done" task's checklist, in order (TASK-948); empty for any other kind. */
  steps: TaskStep[];
  /** TASK-951. Null unless the task is "get-done" and has a finish date. */
  finishBy: TaskFinishBy | null;
  /** Null for a task that has not missed a check-in (TASK-930). */
  noRecentUpdate: TaskNoRecentUpdate | null;
  /** TASK-950. When a person marked the task done, ISO; null while it isn't Done. */
  doneAt: string | null;
  /** Newest first, at most 50. */
  updates: TaskUpdate[];
  /** The person's replies, newest first, at most 50 (TASK-931). */
  replies: TaskReply[];
}

/** One check-in's read-only page (TASK-911): GET /api/workspace/tasks/:agentId/:routineId/checkins/:conversationId. */
export interface TaskCheckin {
  kind?: TaskKind | 'repeat';
  /** A shared Repeat thread may include several runs; never attribute all of it to one. */
  sharedThread?: boolean;
  /** The task's name, fenced to one line: the breadcrumb's middle crumb. */
  taskName: string;
  /** The agent's name, as the roster has it. */
  agentName: string;
  /** The check-in, built exactly as its Updates entry is. Its conversationId is the one asked for. */
  checkIn: TaskUpdate;
  /** What started it. 'manual' is Check now or the agent's own start, which can't be told apart (TASK-908). */
  triggerSource: RoutineFireView['triggerSource'];
  /** What the agent said and did, as the agent view draws it: no user-role rows, no thinking, no memories used. */
  thread: ThreadMessage[];
  /** How the approval cards in `thread` were read, the agent view's field. */
  decisions: { status: WorkspaceReadStatus };
}

// ---------------------------------------------------------------------------
// Artifacts — the agent's finished pieces of work (docs, pages, sheets).
//
// Client mirrors of the owner shapes `routes-artifacts.ts` answers with, read
// through zod so a malformed 200 is a failed read, never an empty list. Not
// imported from `@ax/attachments` (invariant 2).
// ---------------------------------------------------------------------------

export const ArtifactSummarySchema = z.object({
  artifactId: z.string(),
  agentId: z.string(),
  title: z.string(),
  mediaType: z.string(),
  kind: ArtifactKindSchema,
  preview: z.string(),
  /** Uppercase, no dot: "PDF". */
  extension: z.string(),
  currentVersion: z.number().int(),
  sizeBytes: z.number(),
  linkOn: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ArtifactSummary = z.infer<typeof ArtifactSummarySchema>;

export const ArtifactVersionSchema = z.object({
  version: z.number().int(),
  mediaType: z.string(),
  sizeBytes: z.number(),
  createdAt: z.string(),
});
export type ArtifactVersion = z.infer<typeof ArtifactVersionSchema>;

export const ArtifactDetailSchema = ArtifactSummarySchema.extend({
  versions: z.array(ArtifactVersionSchema),
});
export type ArtifactDetail = z.infer<typeof ArtifactDetailSchema>;

/** What a share-link holder sees: no artifact id, no version numbers. */
export const SharedArtifactViewSchema = z.object({
  title: z.string(),
  kind: ArtifactKindSchema,
  preview: z.string(),
  extension: z.string(),
  mediaType: z.string(),
  sizeBytes: z.number(),
  updatedAt: z.string(),
  agentName: z.string().nullable(),
});
export type SharedArtifactView = z.infer<typeof SharedArtifactViewSchema>;

export const ArtifactListSchema = z.object({ artifacts: z.array(ArtifactSummarySchema) });
export const ArtifactDetailBodySchema = z.object({ artifact: ArtifactDetailSchema });
export const ArtifactSummaryBodySchema = z.object({ artifact: ArtifactSummarySchema });
export const ArtifactTextSchema = z.object({ text: z.string(), truncated: z.boolean() });
export const ArtifactTokenSchema = z.object({ url: z.string(), expiresAt: z.string() });
export const ArtifactShareCodeSchema = z.object({ shareCode: z.string().nullable() });
export type ArtifactTokenPurpose = 'view' | 'download';
export type ArtifactLinkAction = 'ensure' | 'off' | 'rotate';

/** How a version is shown (the server decides from the stored media type). */
export const ARTIFACT_PREVIEW_KINDS = ['html', 'markdown', 'image', 'text', 'pdf', 'none'] as const;
export type ArtifactPreviewKind = (typeof ARTIFACT_PREVIEW_KINDS)[number];

/** A preview word we don't know is drawn as `none` (Download only), never guessed at. */
export function artifactPreviewKind(raw: string): ArtifactPreviewKind {
  return (ARTIFACT_PREVIEW_KINDS as readonly string[]).includes(raw) ? (raw as ArtifactPreviewKind) : 'none';
}
