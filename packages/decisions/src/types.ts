/**
 * @ax/decisions — the Decision row.
 *
 * One row, three renderers (the in-thread card, the Today queue, and Slack's
 * Allow/Deny prompt in the thread, TASK-1095). There is no separate "live
 * approval" concept — an approval abandoned by its agent is the same row as
 * any other, which is what lets `decisions:approve` re-route it to the host
 * replay on the spot.
 *
 * It does NOT, however, degrade into the queue for free, and this file used to
 * claim it did. The row cannot tell you the agent left; only a live read can.
 * So approve-time asks (TASK-277) — see `Attendance` below.
 *
 * These shapes mirror `packages/channel-web/mock/workspace-types.ts`, which was
 * drawn against what the host would persist. A divergence between the two is a
 * bug in one of them, not a variation.
 *
 * ONE DIVERGENCE IS DELIBERATE AND RECORDED HERE. AW-5 adds
 * `'approved-pending-agent'` to `DecisionStatus` and three fields to
 * `Decision`; the prototype's copy does not have them. The prototype's mock
 * machine cannot produce that status, and its renderers key on
 * `executed | dismissed`, so adding the value there would widen a union that
 * nothing narrows — a resolved decision would render as still-actionable.
 * AW-11 (TASK-234) replaces the mock with these types outright and reconciles
 * the renderers in the same change. Until then this comment is the record.
 */
import type { SafeToolCode, SafeToolField, ToolCall } from '@ax/core';
import { z } from 'zod';

export type { ToolCall };

/**
 * Which CHANNEL opened the conversation that produced this decision. Captured
 * at hold time and never revisited.
 *
 *   - `attended`   — a live channel (web, or a Slack thread since TASK-1095)
 *                    with a human expected to answer inside the keepalive
 *                    budget, so an agent MAY still be warm when they do.
 *   - `unattended` — routine tick or webhook, or an outsider's turn in any
 *                    channel (TASK-1091). Nothing was ever waiting on the
 *                    answer; the host replays the recorded call (AW-5).
 *
 * IT DOES NOT PICK THE EXECUTION PATH ON ITS OWN, and reading it as though it
 * did is the bug TASK-277 fixed. `attended` says an agent COULD be there and
 * goes on saying it for the life of the row — a web conversation is still
 * `attended` hours after its runner was reaped. Whether one IS there is a
 * question only the present can answer, so `decisions:approve` re-reads the
 * conversation's live session at approve time and routes on both together. A
 * decision held on a web thread the person came back to a day later is
 * `attended` and runs host-side.
 *
 * Deliberately NOT `web`/`routine`: a Slack channel plugin would add a
 * *channel*, not a new attendance value.
 */
export type Attendance = 'attended' | 'unattended';

export type DecisionKind = 'action' | 'grant';

/**
 * Which side runs the call once a human says yes. Decided at approve time from
 * `Attendance` AND a live session read, never from the stored field alone.
 */
export type ExecutionPath = 'agent-executes' | 'host-replays';

/**
 * `stale` is not a failure — it is the freshness guard doing its job. The world
 * moved between hold-time and approval, so the decision RE-OPENS carrying what
 * changed instead of executing something the human would not have approved had
 * they seen the current state.
 *
 * `executed` means "a human approved this and the authorisation stands". On the
 * unattended path AW-5's host replay has actually run the call; on the attended
 * path the authorisation is consumed at the pre-call gate by the still-warm
 * agent re-issuing its call.
 *
 * `approved-pending-agent` is the honest answer for a call the host physically
 * CANNOT make: no `tool:execute:<name>` hook (`tool.execute-host` dispatches to
 * it, and a tool whose descriptor says `executesIn: 'sandbox'` has none, and no
 * sandbox to run in once the turn ended) AND, for a connector key
 * `mcp.<ns>.<tool>`, no `connectors:call-tool` either, or a connector call
 * held in a chat (`attended`) whose session has gone: the host makes connector
 * calls only for rows held during a task run (review F1). The approval is real
 * and stands at the gate — the call goes ahead if a later run makes exactly
 * the same request. It is deliberately NOT `executed`, because `executed` is
 * a claim that the thing happened (design H1), and the receipt reads
 * "Approved — it can do this the next time it tries", never "Sent".
 *
 * `failed` means the host tried the replay and the tool threw (anything but
 * a timeout on a non-routine host tool); or the host has no report of how the call ended
 * (`replayAbandonedAt`; the receipt then says it cannot tell): the bus stopped
 * waiting on a host tool that may still be running (TASK-285), a connector
 * call got no reliable answer, or the host died mid-flight and the sweep gave
 * up on it; or the connector's service answered that it did not work, so the
 * tool may have run (abandoned too, with `TOOL_ERROR_REPLAY_CODE`; the receipt
 * says it may have done part of it). When it threw, nothing was completed. In
 * every case the standing authorisation is gone, and the agent must raise the
 * call again rather than silently inheriting a yes for an action that did not
 * happen (or may not have).
 */
export const DECISION_STATUSES = [
  'pending',
  'executed',
  'approved-pending-agent',
  'dismissed',
  'stale',
  'expired',
  'failed',
] as const;

/**
 * THE list, written once. The union below, `DecisionStatusSchema` and
 * `RECEIPT_STATUSES` are all read off this array rather than restated, because
 * a status added to one spelling and missed in another fails SILENTLY: a row
 * that never reaches a reader looks exactly like a row that never happened.
 * That is not hypothetical — it is TASK-447, where a hand-listed receipt set
 * dropped two of these seven and the Activity feed lost every decision the
 * person turned down.
 */
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

/**
 * The statuses a human can still act on. Nothing has been settled, so there is
 * no outcome to report and nothing to file in Activity — and `stale` is in here
 * for exactly that reason: the freshness guard RE-OPENS the row, it does not
 * close it.
 *
 * Everything NOT in here is terminal, and a terminal decision owes the person a
 * line. That is the whole rule, and it is stated as a complement rather than as
 * a second list so that adding a status cannot quietly omit it from the feed
 * (TASK-447).
 *
 * Exported because the store's conditional updates, the expiry sweep and
 * `receiptFor` all have to agree on this set, and a second copy is how they
 * stop agreeing.
 */
export const OPEN_STATUSES: readonly DecisionStatus[] = ['pending', 'stale'];

/**
 * The two statuses that carry a standing authorisation the pre-call gate will
 * honour. Exported because the partial unique index, `takeApproval` and the
 * undo path all have to agree on this set, and three copies of a list is how
 * they stop agreeing.
 */
export const AUTHORISING_STATUSES: readonly DecisionStatus[] = [
  'executed',
  'approved-pending-agent',
];

/**
 * Captured WITH the decision at hold-time. `value` is OPAQUE — the tool that
 * produced the call decides what "unchanged" means (a thread's head message id,
 * a calendar slot etag, a document revision) and the UI never parses it.
 * `label` is the only part a human reads.
 *
 * `value` is opaque to everything EXCEPT the tool that wrote it, and that is
 * load-bearing: `tool-freshness:check:<tool>` is handed the predicate and
 * nothing else, so a producer that needs to know WHAT to re-read encodes it in
 * its own token. The host never parses one.
 *
 * `label` IS NULLABLE, and that is the freshness guard's own doing (AW-7). The
 * "checked against…" clause describes hold-time; the instant the guard trips,
 * that sentence is FALSE. Repeating it under an alert saying the world moved is
 * worse than silence, so a stale row drops the clause rather than showing it
 * stale (design §3.4). A producer with nothing legible to say may also send
 * null — the predicate still guards, it just has no sentence.
 *
 * NO TOOL PRODUCES ONE TODAY. The one that did asked to install a catalog
 * skill, and skills are no longer installed. A decision whose tool produces none
 * is unguarded — correct for a call with nothing meaningful to re-check. A row
 * stored while there was a producer still carries its predicate, and approving
 * it fails closed: nobody can say whether what it was checked against moved.
 */
export interface FreshnessPredicate {
  kind: string;
  value: string;
  label: string | null;
}

/**
 * TASK-1046, review F3 — what `replayError` holds on an ABANDONED row when the
 * connector's service answered that the call did not work (MCP `isError`, or
 * a JSON-RPC error object: review r3 S1).
 *
 * The tool may have run and done part of the work, so the row is written
 * abandoned (`failed` + `replayAbandonedAt`) like any outcome nobody can vouch
 * for, and never reads "Nothing was completed". But it was not interrupted
 * either, and this closed code is how a reader tells the two apart with no new
 * status and no migration: `receiptFor` turns it into `TOOL_ERROR_RECEIPT`, and
 * channel-web projects it as the card's `toolReportedError` (the same literal,
 * pinned on both sides). A code, not a sentence: nothing renders it.
 *
 * It means this ONLY on an abandoned row. An ordinary failure's `replayError`
 * is a sanitised executor message, and one that happens to read `tool-error` is
 * still an ordinary failure.
 */
export const TOOL_ERROR_REPLAY_CODE = 'tool-error';
export type ToolErrorReplayCode = typeof TOOL_ERROR_REPLAY_CODE;

export interface Decision {
  id: string;
  agentId: string;
  /** Who may see and resolve it. */
  ownerUserId: string;
  conversationId: string;
  kind: DecisionKind;
  attendance: Attendance;
  status: DecisionStatus;
  /**
   * The recorded call, verbatim — `{ id, name, input }`. Replayed byte for byte
   * on approval, which is what lets the approval card claim to be WYSIWYG.
   *
   * `input` is MODEL-AUTHORED and therefore untrusted. It is stored, and it is
   * never interpolated into any of the prose fields below. See the PR's
   * prompt-injection note.
   */
  call: ToolCall;
  /** Canonical-JSON sha256 of `{name, input}`. The idempotency key. */
  callFingerprint: string;
  /** Which policy rule held it, when a rule did. */
  ruleId: string | null;
  /**
   * Whether the rule that held this call said approving it cannot be taken
   * back. CAPTURED AT HOLD TIME, not re-read at approval time: the policy that
   * governs an approval is the policy that was in force when the human was
   * asked, and re-evaluating would second-guess a decision they already made.
   *
   * When true, the host replay is deferred by `UNDO_WINDOW_MS` so the undo
   * window is a real grace period BEFORE the outward action — otherwise "undo"
   * is a button that cannot undo anything (design H1). Undo does not un-send an
   * email; it only cancels a send that has not happened yet.
   */
  irreversible: boolean;
  freshness: FreshnessPredicate | null;
  /** One line, the queue row. HOST-AUTHORED. */
  summary: string;
  /** The paragraph shown when the row is expanded. HOST-AUTHORED. */
  detail: string;
  /**
   * The quoted artifact — the actual email body, the actual invite. Always
   * `null` in AW-4: a preview synthesised out of model output would put
   * untrusted prose on a trust surface, and no tool supplies an authored one
   * yet.
   */
  preview: { meta: string; body: string } | null;
  primaryLabel: string;
  secondaryLabel: string;
  ghostLabel: string;
  /**
   * Authored outcome strings. Deliberately BOTH stored rather than derived:
   * the design this came from built the dismissed line by regexing the
   * approved one and shipped "You took over from Inbox — sent your reply to
   * Priya" for a reply that was never sent (design H1).
   */
  approvedText: string;
  dismissedText: string;
  createdAt: string;
  expiresAt: string;
  /** ISO, set when the decision left `pending`. Drives the undo window. */
  resolvedAt: string | null;
  /** Set only when the freshness guard trips. Human-readable prose. */
  staleReason: string | null;
  /**
   * Set when an approved decision's authorisation has been taken up — the
   * agent re-issued its held call and the gate let it through exactly once.
   * The partial unique index keys on this: `status IN
   * ('executed','approved-pending-agent') AND consumed_at IS NULL` is "one
   * standing authorisation per (agent, person, call)".
   */
  consumedAt: string | null;
  /**
   * When a DEFERRED host replay becomes due — `resolvedAt + UNDO_WINDOW_MS` for
   * an irreversible call. Null means there is nothing waiting to run: either
   * the replay already happened, or this decision never had one.
   *
   * The sweep claims a due row by setting this back to null in the same
   * conditional UPDATE that returns it, so two replicas cannot both replay.
   */
  replayDueAt: string | null;
  /**
   * When the host TOOK OWNERSHIP of the replay — set the instant it commits to
   * making the call, and never cleared.
   *
   * This is the in-flight marker, and it closes the window between "the host
   * decided to run this" and "the host finished running it". Without it, an
   * agent that happened to re-issue the byte-identical call during those few
   * hundred milliseconds would consume the standing authorisation and run the
   * call as well: one approval, two executions. `takeApproval` and `restore`
   * both refuse a row that carries it.
   *
   * It is also what makes the deferred sweep one-shot across replicas: the
   * claim sets this and clears `replayDueAt` in a single statement, so a second
   * sweep — in this process or another host — matches nothing.
   */
  replayClaimedAt: string | null;
  /**
   * When the HOST actually performed the call, if it did.
   *
   * This is not decoration — it is the second half of "one approval, one
   * execution". `consumedAt` records the AGENT taking the authorisation up;
   * this records the HOST doing so. Both take the row out of the partial unique
   * index, out of `takeApproval`, and out of `restore`, because once the call
   * has been made there is no standing authorisation left to honour, nothing
   * for a later identical agent call to cash in, and nothing an undo can take
   * back.
   */
  replayedAt: string | null;
  /**
   * When the host GAVE UP on knowing whether a call it took went out.
   *
   * Only ever on a row that is `failed`, and there are two writers. The
   * stranded-flight reclaim (TASK-253): the host stamped `replayClaimedAt`,
   * died inside the call, and nothing was left to record what happened. And
   * `markOutcomeUnknown`: a host connector call that went out and got no
   * reliable answer — a timeout, a dropped connection, a reply it could not
   * read (TASK-1046) — or a host tool call the bus stopped waiting on, which
   * may still be running (TASK-285). Same meaning to a reader: no report, so
   * the only honest receipt is that we cannot say. A host that was merely FROZEN can still thaw and
   * finish; `markReplayed` clears this stamp when it does, so "set" never
   * coexists with `replayedAt`. Since review F3 `markOutcomeUnknown` also
   * writes it for a connector call whose service answered that it did not
   * work (the tool may have run), with `replayError` set to
   * `TOOL_ERROR_REPLAY_CODE`: a report, but not
   * one that says nothing happened. Both writers free the standing authorisation
   * the flight was holding, so the same call can be held and approved again.
   *
   * It exists because the row cannot otherwise tell the two kinds of `failed`
   * apart, and the receipt has to. An ordinary failure is a REPORT — the
   * executor threw, so "nothing was completed" is something we know. This is an
   * ABSENCE: the crash, or the lost answer, could have landed either side of
   * the tool's own side effect, so the only honest receipt is that we cannot
   * say. See `ABANDONED_RECEIPT`.
   */
  replayAbandonedAt: string | null;
  /**
   * The host executor's failure detail, sanitised. Kept for the audit trail
   * ONLY — the receipt a human reads is always the authored failure line, never
   * this string, because a host tool's message can quote model-authored input
   * back at us. For a connector call the host made (TASK-1046) it is never the
   * service's words at all: it is our sentence for the closed reason code
   * (`CONNECTOR_CALL_DETAIL`, or a policy refusal).
   *
   * Null on an abandoned row, and that is not an oversight: no executor ever
   * reported anything, so there is no detail to carry. The reclaim does not
   * write its own prose here — this field is the TOOL's words, and filling it
   * with ours would make the audit trail unreadable as either. The one
   * exception is a closed code, never prose: `TOOL_ERROR_REPLAY_CODE` on an
   * abandoned row whose service said the call failed, after the tool may have
   * run (review F3).
   */
  replayError: string | null;
  /**
   * TASK-574 — when a DEFERRED delivery to the warm agent becomes due:
   * `resolvedAt + UNDO_WINDOW_MS` on the attended path. Null means nothing is
   * waiting to be handed over — it was delivered, it was never attended, it was
   * undone, or the agent took the approval up on its own first.
   *
   * The attended twin of `replayDueAt`, and deliberately NOT the same field:
   * a due replay runs the call on the HOST, a due delivery only tells the agent
   * that a person answered. The warm agent is told after the undo window
   * closes rather than at once, because once the runner has pulled the
   * resolution no Undo can recall it — the agent's re-issued call would then
   * meet a row that is pending again and be held a second time.
   */
  deliveryDueAt: string | null;
  /**
   * TASK-574 — when the sweep handed the resolution to the warm agent (or took
   * the host fallback because nobody was there any more). Once set, the row can
   * no longer be undone: the agent has been told, and an Undo that reported
   * success would be followed by the agent acting on the yes anyway.
   */
  deliveredAt: string | null;
  /** Chosen by the authenticated approver; model input never selects scope. */
  approvalScope: 'once' | 'agent-routines';
  consentExpectedRevision: string | null;
  consentDeliveryState: 'none' | 'pending' | 'delivered' | 'failed';
  consentGranted: boolean | null;
  /** First release-due delivery claim. Accepted intent can reconcile a lost ack after expiry. */
  consentDeliveryClaimedAt: string | null;
  routineReleaseAt: string | null;
  routineAuthorizationId: string | null;
  routineExecutionFingerprint: string | null;
  /** Only settlement of a proved effect may produce a successful routine receipt. */
  routineOutcome: 'succeeded' | 'failed' | null;
  routineFailureCode: SafeToolCode | null;
  routineFailureField: SafeToolField | null;
}

export type ActivityKind =
  | 'done'
  | 'held'
  | 'approved'
  | 'dismissed'
  | 'working'
  | 'stopped'
  | 'expired';

/**
 * A receipt. `at` is an ISO instant — the prototype's `day`/`time` pair was a
 * display concern and now belongs to AW-10's renderer, which buckets by date in
 * the reader's own timezone rather than being handed "Today" by a server that
 * does not know where the reader is.
 */
export interface ActivityEvent {
  id: string;
  agentId: string;
  at: string;
  text: string;
  kind: ActivityKind;
  tag: string | null;
  /** Links a receipt back to the decision that produced it. */
  decisionId: string | null;
}

// ---------------------------------------------------------------------------
// Hook I/O
// ---------------------------------------------------------------------------

export interface DecisionsListInput {
  userId: string;
  agentId?: string | undefined;
  /**
   * Exact status filter. Omitted means "everything still actionable by a
   * human" — `pending` and `stale`, the two statuses the machine calls open.
   */
  status?: DecisionStatus | undefined;
}

/** Bounded authoritative history in one owned conversation, across statuses. */
export interface DecisionsConversationInput { userId: string; agentId: string; conversationId: string; }

export interface DecisionsListOutput {
  decisions: Decision[];
}

/**
 * "How many decisions did this agent raise for this person, in this window?"
 *
 * ONE QUESTION, and it exists because `decisions:list` cannot be asked it.
 * That hook takes ONE exact status (omitted means the open ones), so the
 * workspace rail's counter — "brought to you in the last 7 days, whatever you
 * decided" — was seven reads walking the status union, each of which swept the
 * expiry table on its way past. Seven table writes to draw one integer, every
 * time the rail rendered (TASK-266).
 *
 * THE WINDOW IS A TIME RANGE OVER WHEN THE DECISION WAS RAISED, and it is
 * trailing: a `since` and no other end. That is the shape of the question a
 * counter asks — "recently" is always "between then and now" — and a decision
 * cannot be raised in the future, so the missing end would filter nothing.
 * Whoever wants a historical window can add the other end when they have one;
 * guessing at it now would ship a second field nobody passes.
 *
 * `since` IS REQUIRED, which is a decision rather than an oversight. Omitting
 * it would have to mean "count everything", and that is two bad things at
 * once: an unbounded scan of a table that only grows, and a number with no
 * stated period beside it. The caller states the window it is about to print.
 *
 * THERE IS NO STATUS FILTER, deliberately and load-bearingly. The rail's
 * question spans every status, and a count that names none is the one kind of
 * count the expiry sweep CANNOT change — expiry rewrites `status` and stamps
 * `resolvedAt`, it never touches `createdAt` and never deletes a row. That is
 * precisely what lets this read skip the sweep `decisions:list` still carries.
 * Adding a status filter here would kill that argument, and whoever adds one
 * inherits the question of what a stale count is worth.
 */
export interface DecisionsCountInput {
  /** A SCOPE, not a hint — the same owner rule `decisions:list` enforces. */
  userId: string;
  /** Omitted counts across every agent this person has. */
  agentId?: string | undefined;
  /** ISO instant, INCLUSIVE — decisions raised at or after it. */
  since: string;
}

export interface DecisionsCountOutput {
  /**
   * How many. Never a page and never a sample, so a caller can print it beside
   * a sentence that says what it counted and have the sentence be true.
   */
  count: number;
}

export interface DecisionsGetInput {
  decisionId: string;
  userId: string;
}

export interface DecisionsGetOutput {
  decision: Decision | null;
}

export interface DecisionsApproveInput {
  approvalScope?: 'once' | 'agent-routines';
  decisionId: string;
  userId: string;
  /**
   * TASK-278 — the chat turn that should carry the continuation, minted by the
   * caller (channel-web's approve route). An opaque correlation id, the same
   * kind already carried on `user-message` session-inbox entries — never
   * parsed, only passed through to the woken runner and echoed back as
   * `streamReqId` so the open thread can attach a stream consumer to it.
   *
   * Honoured ONLY on the agent-executes path, where it is STORED on the row
   * and rides the deferred delivery once the undo window closes (TASK-574).
   * Every other outcome (parked, host replay, deferred replay, already
   * resolved) ignores it: there is no warm turn to correlate. Malformed values
   * are dropped, never fatal — the approval itself must not fail over a
   * streaming hint.
   */
  continuationReqId?: string;
  /**
   * TASK-1046, review F2 — did the surface the person approved on show them
   * the WHOLE request? The host sends a connector call's recorded input
   * verbatim, so it makes one only on `true`. A surface that cut the request
   * short (channel-web's card caps it and says "This is only the beginning…"),
   * or that says nothing, leaves the call to park for the agent
   * (`approved-pending-agent`): absent, false or any other value fails closed,
   * so a stale client or another caller cannot trigger a host write.
   *
   * The approving surface computes it from its own rendering of the stored
   * call, never from anything its client sends. A `tool:execute:<name>` host
   * replay ignores it.
   */
  requestShownInFull?: boolean;
}

export interface DecisionsApproveOutput {
  decision: Decision | null;
  /**
   * Whether the HOST ran the call as part of this approval. `false` on the
   * attended path, where the warm agent runs its own call; `false` for a
   * sandbox-only tool the host cannot replay; `false` for an irreversible call
   * whose replay is deferred until the undo window closes. It is only ever
   * `true` when a host executor actually returned.
   */
  executed: boolean;
  /**
   * Which side runs it. `'agent-executes'` on the attended path,
   * `'host-replays'` when the host ran it or is about to. Null when nothing
   * runs at all — a sandbox-only tool the host cannot replay, an expired row, a
   * stale row, or a click on something already resolved.
   */
  path: ExecutionPath | null;
  /**
   * WHY THIS APPROVAL DID NOT DO WHAT IT LOOKS LIKE IT DID. These reach it,
   * and none is ever a receipt — a renderer shows the authored failure line
   * and this decision's id, never this string:
   *
   *   * the host executor's own failure detail when the replay threw, sanitised;
   *   * `CLAIM_REFUSED_DETAIL`, when the partial unique index refused the claim
   *     because an identical call from this agent is already authorised, by
   *     the same person, and has not been carried out (a team-mate's yes has a
   *     slot of its own). That refusal used to be absorbed in silence, which
   *     is what made a replay stranded by a crash look like an approve button
   *     that does nothing (TASK-253).
   *   * a routine change's authored failure line (`ROUTINE_GRANT_FAILED`, or
   *     `routineFailureText` of the row);
   *   * `CLAIM_ALREADY_RAN_DETAIL` or `CLAIM_OUTCOME_UNKNOWN_DETAIL` (TASK-286),
   *     when an identical request this person approved on another card — one
   *     answered after this card was raised, which an undo or a retry raced
   *     against that approval makes possible — already ran, or went out with
   *     no answer. Running this one too would
   *     make the call twice. The row stays open, as it does for
   *     `CLAIM_REFUSED_DETAIL`.
   *
   * Null when nothing went wrong, which includes every ordinary success.
   */
  error: string | null;
  /**
   * ISO instant the approved thing actually starts happening, when that is
   * not now: a DEFERRED host replay of an irreversible call, or (TASK-574) the
   * deferred hand-over to a warm agent on the attended path. Either way it is
   * exactly when the undo window closes — the grace period is the reason the
   * deferral exists. Null on every path that acts at once or not at all.
   */
  pendingUntil: string | null;
  /**
   * TASK-278 — the continuation turn's reqId, echoed from the input's
   * `continuationReqId`. Non-null ONLY when the resolution is SCHEDULED for a
   * warm agent that will emit the continuation under this id once the undo
   * window closes (`pendingUntil`, TASK-574); the open thread attaches its
   * stream consumer to it — at `pendingUntil`, not before, and not at all if
   * the person undoes first. Null on every other path — parked, host replay,
   * deferred replay, already resolved, or no id was offered — where there is
   * no live turn to watch. A renderer must never promise a live continuation
   * off anything but a non-null value here.
   *
   * Known residue: a session that ENDS inside the window is found at delivery
   * time and falls back to the host replay; nothing then runs under this id.
   */
  streamReqId: string | null;
}

/**
 * What a resolved decision says happened — DERIVED from the row on every read,
 * never stored and never fired. See `receipts.ts` for why that is the whole
 * design rather than an implementation detail.
 *
 * There is no `retracted` outcome and there is nothing to remove. An undone
 * decision is `pending` again, and a `pending` row has no receipt.
 *
 * `receipt` is HOST-AUTHORED prose, chosen per outcome. It is never derived
 * from another outcome's string and never contains `call.input`.
 *
 * A FAILED replay gets one too. An action that did not happen must leave a
 * trace saying so; the alternative is silence, which a reader correctly
 * interprets as "nothing was approved" (design H1).
 */
export const DECISION_RECEIPT_OUTCOMES = [
  /** The call was made. The ONLY one of these that claims the action happened. */
  'executed',
  /** The host tried it and the tool threw — or took the flight and never came back. */
  'failed',
  /** Approved, and standing at the gate until the agent next runs. Nothing yet. */
  'pending-agent',
  /**
   * The person said no. `receipt` is the row's own `dismissedText` — authored
   * when they were asked, and written from scratch rather than derived from
   * `approvedText`, so it states what did NOT happen.
   *
   * It is an outcome of its own and not an absence (TASK-447). A decline is
   * something that happened to the person: they were interrupted, they were
   * asked, and they answered. Leaving it out of the feed made the record of
   * their refusals the one part of the history they could not see, while
   * "Brought to you" went on counting it.
   */
  'declined',
  /**
   * Nobody answered in time. Also not an absence: the agent stopped, waited,
   * and gave up, and "it asked and I missed it" is a thing a person needs to be
   * able to find. `receipt` is a constant — `dismissedText` would claim a
   * choice that was never made.
   */
  'expired',
] as const;

/**
 * THE outcome list, written once — same discipline as `DECISION_STATUSES`, and
 * for a sharper reason.
 *
 * The union and `DecisionReceiptSchema`'s `z.enum` used to be two hand-written
 * copies, and the `as unknown as z.ZodType` cast the schema carries means
 * TypeScript will not notice when they disagree. That enum is load-bearing:
 * `decisions:recent-receipts-for-agent` registers it as `returns`, so an
 * outcome present in the union and in `receiptFor` but missing from the enum
 * is DROPPED on the bus — silently, with the row simply absent from the feed,
 * which is TASK-447's failure mode all over again one layer down. Deriving
 * both from this array makes that disagreement impossible to write.
 */
export type DecisionReceiptOutcome = (typeof DECISION_RECEIPT_OUTCOMES)[number];

export interface DecisionReceipt {
  decisionId: string;
  agentId: string;
  outcome: DecisionReceiptOutcome;
  receipt: string;
  /**
   * ISO instant — the moment the question was SETTLED (`resolvedAt`). Usually
   * the moment the person answered; on an `expired` receipt it is the sweep's
   * clock rather than anything they did, which is why that row's sentence
   * claims no choice on their behalf. It orders the feed, cuts the page, and
   * prints on the row; see `receiptFor`.
   */
  at: string;
  /**
   * The host executor's failure detail, sanitised, on a `failed` receipt only.
   * AUDIT TRAIL beside the receipt, never the receipt itself — a host tool's
   * message can quote model-authored input back at us.
   */
  error: string | null;
}

/**
 * `decisions:recent-receipts-for-agent` — one agent's receipts, newest first.
 *
 * Shaped to page identically to `routines:recent-fires-for-agent`, because the
 * Activity feed merges the two into one collection and two sources that
 * paginate differently cannot be merged without dropping rows.
 *
 * `before` is an ISO instant and EXCLUSIVE, matching the cursor the feed hands
 * its client. It is an instant rather than a row id on purpose: a row id is
 * storage vocabulary, and no alternate backend could reproduce one.
 *
 * `userId` is a SCOPE, not a hint. A team agent can carry decisions belonging
 * to several people, so reaching the agent is not the same as being entitled to
 * read its queue — the same rule `decisions:list` and `decisions:get` already
 * enforce.
 */
export interface DecisionsRecentReceiptsInput {
  userId: string;
  agentId: string;
  /** Page size. Clamped by the plugin; the caller asks, we decide. */
  limit?: number | undefined;
  /** ISO instant. Strictly older than this. */
  before?: string | undefined;
}

export interface DecisionsRecentReceiptsOutput {
  receipts: DecisionReceipt[];
}

/** Input to the `decisions:sweep` maintenance hook. */
export interface DecisionsSweepInput {
  /** Cap on due replays claimed in one pass. Defaults to a small batch. */
  limit?: number | undefined;
}

export interface DecisionsSweepOutput {
  /** Open decisions moved to `expired`. */
  expired: number;
  /**
   * Stranded flights RECLAIMED in this pass — rows a host took ownership of and
   * never came back from, moved to `failed` so the standing authorisation they
   * were holding is released (TASK-253).
   *
   * A count of rows GIVEN UP ON, never of calls made: the reclaim runs nothing,
   * which is what makes reclaiming an early row survivable. A non-zero number
   * here means a host died mid-replay and is worth an operator's attention.
   */
  reclaimed: number;
  /**
   * Deferred replays claimed and SETTLED in this pass — attempted and recorded,
   * whichever way they went. A replay that failed still counts here, because
   * the number answers "did the sweep do its job", not "did the tools succeed";
   * the per-decision outcome is on the row, and the receipt is read back off
   * the row (`decisions:recent-receipts-for-agent`).
   */
  replayed: number;
  /**
   * TASK-574 — deferred deliveries to a warm agent claimed in this pass. Each
   * one was either delivered or, when nobody was listening any more, handed to
   * the host fallback (`replayed` does not count those; the row says which).
   */
  delivered: number;
}

export interface DecisionsDismissInput {
  decisionId: string;
  userId: string;
}

export interface DecisionsDismissOutput {
  decision: Decision | null;
}

export interface DecisionsUndoInput {
  decisionId: string;
  userId: string;
}

export interface DecisionsUndoOutput {
  decision: Decision | null;
  undone: boolean;
}

/**
 * Fired when a call is held. Consumed by channel-web's SSE (AW-11) to push an
 * in-thread card.
 *
 * Deliberately does NOT carry `call.input`: a subscriber that rendered raw
 * model output would put untrusted text on a trust surface. It carries
 * `summary` so a renderer never has to key off `call.name` — which would break
 * the day a connector-backed tool is renamed upstream.
 */
export interface DecisionRaisedPayload {
  decisionId: string;
  agentId: string;
  conversationId: string;
  summary: string;
}

// ---------------------------------------------------------------------------
// `returns` schemas
//
// A `z.object` STRIPS keys it does not declare, so every field of `Decision`
// has to appear here or it vanishes silently on the way out of the bus. The
// canary asserts the key set to catch exactly that drift.
// ---------------------------------------------------------------------------

export const ToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  input: z.unknown(),
});

export const FreshnessPredicateSchema = z.object({
  kind: z.string(),
  value: z.string(),
  // Nullable since AW-7 — a stale row drops its "checked against…" clause. A
  // `z.object` STRIPS what it does not declare, so this half of the shape
  // change matters as much as the interface's: a non-nullable schema here
  // would make every stale decision fail validation on its way out of the bus.
  label: z.string().nullable(),
});

// Built FROM `DECISION_STATUSES`, never beside it. `.options` is therefore the
// union itself, which is what lets `receipts.test.ts` roll-call every status
// without hand-listing them a third time.
export const DecisionStatusSchema = z.enum(DECISION_STATUSES);

export const DecisionSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  ownerUserId: z.string(),
  conversationId: z.string(),
  kind: z.enum(['action', 'grant']),
  attendance: z.enum(['attended', 'unattended']),
  status: DecisionStatusSchema,
  call: ToolCallSchema,
  callFingerprint: z.string(),
  ruleId: z.string().nullable(),
  irreversible: z.boolean(),
  freshness: FreshnessPredicateSchema.nullable(),
  summary: z.string(),
  detail: z.string(),
  preview: z.object({ meta: z.string(), body: z.string() }).nullable(),
  primaryLabel: z.string(),
  secondaryLabel: z.string(),
  ghostLabel: z.string(),
  approvedText: z.string(),
  dismissedText: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  resolvedAt: z.string().nullable(),
  staleReason: z.string().nullable(),
  consumedAt: z.string().nullable(),
  replayDueAt: z.string().nullable(),
  replayClaimedAt: z.string().nullable(),
  replayedAt: z.string().nullable(),
  replayAbandonedAt: z.string().nullable(),
  replayError: z.string().nullable(),
  deliveryDueAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  approvalScope: z.enum(['once', 'agent-routines']),
  consentExpectedRevision: z.string().nullable(),
  consentDeliveryState: z.enum(['none', 'pending', 'delivered', 'failed']),
  consentGranted: z.boolean().nullable(),
  consentDeliveryClaimedAt: z.string().nullable(),
  routineReleaseAt: z.string().nullable(),
  routineAuthorizationId: z.string().nullable(),
  routineExecutionFingerprint: z.string().nullable(),
  routineOutcome: z.enum(['succeeded', 'failed']).nullable(),
  routineFailureCode: z.string().nullable(),
  routineFailureField: z.string().nullable(),
}) as unknown as z.ZodType<Decision>;

export const DecisionsListOutputSchema = z.object({
  decisions: z.array(DecisionSchema),
}) as unknown as z.ZodType<DecisionsListOutput>;

export const DecisionsCountOutputSchema = z.object({
  // The WHOLE shape, and it has to stay that way: a `z.object` STRIPS keys it
  // does not declare, so a field added to the output and not added here leaves
  // on the bus as `undefined` with nothing logged. One field today — the rule
  // is for whatever it grows into.
  count: z.number(),
}) as unknown as z.ZodType<DecisionsCountOutput>;

export const DecisionReceiptSchema = z.object({
  decisionId: z.string(),
  agentId: z.string(),
  // Built FROM the union's own array, never beside it — a `z.enum` that falls
  // behind the union does not fail loudly, it makes `returns` validation drop
  // the whole row on the bus, and the feed silently loses exactly the outcomes
  // this schema forgot.
  outcome: z.enum(DECISION_RECEIPT_OUTCOMES),
  receipt: z.string(),
  at: z.string(),
  error: z.string().nullable(),
}) as unknown as z.ZodType<DecisionReceipt>;

export const DecisionsRecentReceiptsOutputSchema = z.object({
  receipts: z.array(DecisionReceiptSchema),
}) as unknown as z.ZodType<DecisionsRecentReceiptsOutput>;

export const DecisionsGetOutputSchema = z.object({
  decision: DecisionSchema.nullable(),
}) as unknown as z.ZodType<DecisionsGetOutput>;

export const DecisionsApproveOutputSchema = z.object({
  decision: DecisionSchema.nullable(),
  executed: z.boolean(),
  path: z.enum(['agent-executes', 'host-replays']).nullable(),
  error: z.string().nullable(),
  pendingUntil: z.string().nullable(),
  streamReqId: z.string().nullable(),
}) as unknown as z.ZodType<DecisionsApproveOutput>;

export const DecisionsSweepOutputSchema = z.object({
  expired: z.number(),
  reclaimed: z.number(),
  replayed: z.number(),
  delivered: z.number(),
}) as unknown as z.ZodType<DecisionsSweepOutput>;

export const DecisionsDismissOutputSchema = z.object({
  decision: DecisionSchema.nullable(),
}) as unknown as z.ZodType<DecisionsDismissOutput>;

export const DecisionsUndoOutputSchema = z.object({
  decision: DecisionSchema.nullable(),
  undone: z.boolean(),
}) as unknown as z.ZodType<DecisionsUndoOutput>;

export interface AuthorizeRoutineCallInput {
  call: ToolCall;
}
export interface AuthorizeRoutineCallOutput {
  authorizationId: string;
  requestId: string;
}
export interface SettleRoutineCallInput {
  authorizationId: string;
  outcome: 'succeeded' | 'failed';
  failureCode?: SafeToolCode;
}
export const AuthorizeRoutineCallInputSchema = z.object({ call: ToolCallSchema }).strict();
export const AuthorizeRoutineCallOutputSchema = z
  .object({ authorizationId: z.string().min(1), requestId: z.string().min(1) })
  .strict();
export const SettleRoutineCallInputSchema = z
  .object({
    authorizationId: z.string().min(1),
    outcome: z.enum(['succeeded', 'failed']),
    failureCode: z.string().optional(),
  })
  .strict();
