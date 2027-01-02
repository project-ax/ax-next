/**
 * What a decision SAYS — in one place, for all three renderers.
 *
 * There is one Decision row and three things that draw it: the Today queue
 * (`DecisionRow`), the in-thread card (`ApprovalCard`), and one day Slack. If
 * each of them decided for itself what `approved-pending-agent` means, we would
 * have three answers to a question with one true answer, and only one of them
 * would ever get fixed. So the branching lives here and the components render
 * what it returns. A test draws both components from the same fixture and
 * compares the strings; that test is the reason this file exists.
 *
 * TWO KINDS OF STRING LIVE HERE, and the difference matters:
 *
 *   - `approvedText` and `dismissedText` come from the SERVER. They are
 *     authored per decision, they know what the action actually was, and they
 *     are never derived from one another. We pass them through untouched.
 *   - The constants below are OURS, and they exist for the outcomes the server
 *     has no per-decision sentence for — an approval the agent has not acted on
 *     yet, a replay that failed, a decision nobody answered in time. Every one
 *     of them is a fixed string, not a template: a receipt assembled by string
 *     surgery out of another receipt is the exact bug the honesty rules were
 *     written for (design H1), and a constant cannot be assembled out of
 *     anything.
 *
 * WORDS ONLY — the REGISTER lives in `lib/read-register.ts` (TASK-290). Which
 * variant an error alert takes, and whether it may carry a title at all, is one
 * rule shared by every surface in the app; the sentences below are deliberately
 * NOT shared, for the reason spelled out at `DECISION_THREAD_READ_FAILED`. Two
 * files because the two answers pull in opposite directions. A surface outside
 * decisions should import the register and none of this.
 *
 * The one line in here that is load-bearing above all others is
 * `DECISION_PENDING_AGENT`. When the host physically cannot make the call
 * itself — a tool that only runs inside the sandbox, and the turn has ended —
 * the approval is real and it stands, but NOTHING HAS HAPPENED. That row says
 * so. It never says "Sent", and it never says "Done".
 */
import { UNDO_WINDOW_MS, type Decision } from '@/lib/workspace-types';

/** Under the buttons of an open row. The whole promise of this surface. */
export const DECISION_NOTHING_YET = 'Nothing happens until you choose';

/**
 * Above a HELD composer (TASK-275). One sentence, two surfaces: the `/`
 * composer and the `/workspace` composer render this same string, so it lives
 * here next to the other decision vocabulary instead of once per component.
 */
export const COMPOSER_HOLD_COPY =
  "We're waiting on your approval above — send is paused until you choose.";

/** Above the composer after a permission from another chat was answered, until that chat is on screen. */
export const COMPOSER_OTHER_CHAT_COPY = 'Opening another chat. Your draft stays here.';

/**
 * What Always Allow still leaves to the person (TASK-906). One copy for the
 * three places that say it: under the Always Allow button on the in-thread
 * card and on the Today row, and in Settings once it's granted. Three
 * hand-kept copies drift, and this sentence changed once already.
 *
 * Delete and Fire now never relax. A task's brief doesn't either: creating a
 * task, or changing any routine's name, instructions, going-well-when or kind
 * (`touchesTaskBrief` in `@ax/routines-contract`, which tool-policy checks
 * before consent can relax a hold). The rule reaches a little further than
 * these words, since a repeat routine's name and instructions ask too. That
 * is the safe direction (design H4): the line may overstate what the agent
 * can do without asking, never understate it.
 */
export const ALWAYS_ALLOW_STILL_ASKS = "Delete, Fire now and a task's instructions still ask.";

/** The line under an Always Allow button. */
export function alwaysAllowRoutinesLine(agentName: string): string {
  return `Allow ${agentName} to create and edit routines for you. ${ALWAYS_ALLOW_STILL_ASKS}`;
}

/**
 * Where a decision came from, in the person's terms, and what it was checked
 * against. One line for both renderers that say it: the Today row, and the
 * in-thread card when it draws an UNATTENDED row (a task check-in's
 * transcript, TASK-911), where the card's attended "I am holding here" would
 * be false.
 *
 * Worth surfacing: it is the difference between "your agent paused
 * mid-conversation" and "something ran at 3am and stopped to ask", and it
 * explains why one continues in place and the other lands in a queue.
 *
 * The freshness label describes what was true at hold-time. Once the guard has
 * tripped that sentence is false, and repeating it under an alert that says
 * the opposite is worse than saying nothing — so the clause is dropped on a
 * stale row rather than shown stale.
 *
 * TWO conditions, not one, and the second is not belt-and-braces: `label` is
 * NULLABLE (AW-7) and the host writes null onto exactly the rows this is
 * about. Not stale is what we MEAN; `label !== null` is what is TRUE on the
 * wire, and a row that arrived stale from the server on a page load has both.
 * Checking only the status would print "checked against: null" the moment the
 * two disagreed.
 *
 * An unattended row held during one of the person's task check-ins names the
 * task instead (TASK-932): "Held during a check-in on “{task}”". The server
 * sets `checkIn` only on such rows, so a repeat routine's or a webhook's run,
 * and a row from an older server, keep the unattended-run words.
 */
export function decisionProvenance(d: Decision, agentName: string): string {
  // An older server leaves `checkIn` out, which reads as no task (TASK-932).
  const checkIn = d.checkIn ?? null;
  const where =
    d.attendance === 'attended'
      ? `Held in your conversation with ${agentName} — it is still waiting there`
      : checkIn !== null
        ? `Held during a check-in on “${checkIn.taskName}”`
        : `Held during an unattended run · ${agentName} ended its turn rather than wait`;
  return d.status !== 'stale' && d.freshness?.label != null
    ? `${where} · checked against: ${d.freshness.label}`
    : where;
}

/**
 * What a stale row leads with.
 *
 * Deliberately NOT "Nothing was sent" — the sentence this replaced. Most held
 * calls are not sends: a calendar move, a file deletion, a payment. Telling
 * someone nothing was SENT, about something that was never going to be sent,
 * is a reassurance aimed slightly past them, and on the one screen where they
 * are deciding whether to trust what we say.
 */
export const DECISION_STALE_LEAD = 'Nothing has happened yet.';
export const DECISION_STALE_ADVICE =
  'Have another look before you approve — it would act on how things are now, not how they were.';

/** The collapsed stale row, where there is room for one clause. */
export const DECISION_STALE_SUMMARY = 'Needs another look — things changed since it asked';

/**
 * The approval stands; the action has not happened. Word for word the sentence
 * `@ax/decisions` puts on the Activity receipt for the same outcome — the two
 * surfaces describing one event differently is how a reader learns not to trust
 * either.
 *
 * The note says nothing about whether the run has ENDED (TASK-1046 review F9):
 * a wake-up the `chat:resume` gate refused (TASK-692) parks a call whose run
 * may still be there, and the note has to be true for that row too.
 */
export const DECISION_PENDING_AGENT =
  'Approved — it can do this the next time it tries.';
export const DECISION_PENDING_AGENT_NOTE =
  'Nothing has happened yet. It can only do this during one of its own runs. If a later run makes exactly this request, it goes ahead without asking you again.';

/** The same yes, to a question asked before we took its tool out (`Decision.toolRetired`): no run can ever make that call. */
export const DECISION_TOOL_RETIRED = 'This kind of request is gone, so nothing changed.';

/** The same yes, to a question about a skill from before agents offered them on a card (`Decision.oldSkillQuestion`). */
export const DECISION_ASK_FOR_SKILL_AGAIN = 'Ask your agent for this skill again. You’ll get to read it first.';

/**
 * Approved, and the grace period has not run out yet.
 *
 * Phrased without naming the action. "About to be sent" would be right for an
 * email and wrong for a calendar move, a payment, a file deletion — and the one
 * thing this line must be is true for whatever it is sitting under.
 */
export const DECISION_GOING_OUT = 'You said yes — it is about to go ahead.';
export const DECISION_GOING_OUT_NOTE =
  'Nothing has happened yet. Undo stops it before it runs. Once it has run, we cannot take it back.';

/**
 * TASK-941. An approval whose undo window has closed but whose outcome hasn't come back: a
 * routine operation, or any call the host is making (`outcomePending`). It is waiting, so it
 * says so, in the going-ahead words above. Never "done": nobody has seen the outcome. The
 * queue keeps re-reading such a row until it lands (`awaitsOutcome`), which is what "We’ll
 * update this" promises.
 */
export const DECISION_UNDERWAY = 'You said yes — it is going ahead now.';
export const DECISION_UNDERWAY_NOTE = 'We’ll update this when it’s done.';

/** The host tried the call and the tool threw. */
export const DECISION_FAILED = 'It tried to do this, and it did not work.';
export const DECISION_FAILED_NOTE =
  'Nothing was completed. Your yes does not carry over, so it will ask again if it still needs to.';

/**
 * The host made the call and got no reliable answer (TASK-1046), so it may have
 * gone through. Joined with one space, the two are word for word
 * `ABANDONED_RECEIPT` in `@ax/decisions` (pinned by literal on both sides):
 * saying "nothing was completed" here would be a lie that gets a person to
 * approve, and post, twice.
 */
export const DECISION_OUTCOME_UNKNOWN =
  'This was interrupted while it was running, so we cannot tell you whether it finished.';
export const DECISION_OUTCOME_UNKNOWN_NOTE = 'Worth checking before you approve it again.';

/**
 * The host made a connector call, and the service answered that it did not
 * work, so the tool may have run (TASK-1046, review F3). Neither line above is true: "Nothing
 * was completed" would send a person to approve, and do, part of it again, and
 * nothing was interrupted, the service answered. The Activity receipt says the
 * same in its own words (`TOOL_ERROR_RECEIPT` in `@ax/decisions`); each side
 * pins its copy by literal.
 */
export const DECISION_TOOL_ERROR = "It tried to do this, and the service said it didn't work.";
export const DECISION_TOOL_ERROR_NOTE = 'It may have done part of it. Worth checking before you approve it again.';

/** Nobody answered in time. */
export const DECISION_EXPIRED = 'This one ran out of time, so nothing happened.';
export const DECISION_EXPIRED_NOTE =
  'It can ask again the next time this comes up.';

/** The undo POST came back saying it changed nothing. */
export const DECISION_UNDO_TOO_LATE =
  'That had already happened, so it could not be taken back.';

/** An approve/dismiss/undo POST that never reached the server. */
export const DECISION_ACTION_FAILED =
  'We could not reach the server, so nothing changed. Try again in a moment.';

/**
 * The heading over a failed read, on the `/` workspace surface.
 *
 * It leads with the fact that survives the outage — somebody is waiting on you
 * — rather than with our plumbing. The body (below) does the apologising. This
 * pair is only ever shown when a live `decisionRaised` frame says a hold really
 * does exist, so it is safe for it to state that as a fact.
 *
 * That precondition is now the general rule, not a local habit: a title needs
 * positive evidence for what it asserts, or the surface goes without one. See
 * `lib/read-register.ts`. It is why `TodayView` has no heading over the same
 * failure and why adding one would be a regression, not a tidy-up.
 */
export const DECISION_READ_FAILED_TITLE = 'Your assistant is waiting on you';

/**
 * `GET /api/workspace/decisions` failed and nothing is coming on its own right
 * now, so the offer is a button. NOT an empty queue.
 *
 * "Nothing coming" is the state, not a claim about attempts having been made —
 * this constant is shared, and there are three ways to be in it. `/workspace`
 * (`TodayView`) has no automatic retry at all, so it shows this on the FIRST
 * failure. The in-thread card shows it before there is a conversation (no
 * retry is armed then, deliberately) and again once `READ_RETRY_DELAYS_MS` is
 * spent. Only the last of those has attempts behind it, which is why the
 * sentence promises nothing about them — see `DECISION_READ_RETRYING` for the
 * one that does, and only while it is true.
 */
export const DECISION_READ_FAILED =
  'We could not load what is waiting on you. Nothing has been decided without you — we just could not read the list back right now.';

/**
 * The same failed read, while another attempt is still coming.
 *
 * "Trying again" is a claim about the code, so it may only be on screen while
 * the code is actually doing it — `useConversationDecisions` retries a failed
 * read a bounded number of times and says so through `retrying`. This sentence
 * was written for TASK-276 and deliberately NOT shipped there, because the
 * retry did not exist yet and a promise with no mechanism behind it is the
 * exact failure this epic keeps finding. It lands here, with the mechanism.
 *
 * It keeps the reassurance the other two lines carry — nothing was decided
 * while we could not see the list — because that is the fact a person actually
 * needs, and the one an unread queue puts in doubt. Shorter than
 * `DECISION_READ_FAILED` on purpose: this state resolves itself, so it is a
 * status line rather than an apology.
 */
export const DECISION_READ_RETRYING =
  'We couldn’t check what’s waiting. Trying again. Nothing has been decided without you.';

/**
 * The read was REFUSED, not failed — the session ran out (401).
 *
 * A separate pair from `DECISION_READ_FAILED` because the two need different
 * people to act. A blip is ours to retry; an expired session is nobody’s to
 * retry — the reader has to sign in again, and until they do, every retry
 * returns the same 401. Offering “try again” there is a button that cannot
 * work, which is how someone ends up clicking at a thing that will never move.
 *
 * The title claims nothing about approvals on purpose. `DECISION_READ_FAILED_TITLE`
 * says an assistant is waiting, and that is only sayable with evidence that one
 * is; this line is about the reader’s session, which the 401 IS the evidence for.
 * Registered like `ConnectorOAuthConnect`’s reconnect copy: plain, blameless,
 * one thing to do next.
 */
export const DECISION_SESSION_EXPIRED_TITLE = 'You’ve been signed out';
export const DECISION_SESSION_EXPIRED =
  'Sign in to pick up where you left off. Nothing has been decided without you.';

/**
 * The approval read behind ONE conversation failed — the notice at the foot of
 * that agent's thread.
 *
 * A separate string from `DECISION_READ_FAILED` above, and not a rewording of
 * it for variety's sake. That one is the whole-queue sentence: it stands over
 * the Today page and speaks about everything waiting on this person. This one
 * stands inside a single conversation, where the honest claim is narrower — we
 * do not know whether THIS conversation is waiting — and where the reader can
 * still go and look at Today. Sharing one string would have meant one of the
 * two surfaces overstating what it actually knows.
 *
 * Two different reads can put it on screen: the server's per-thread read, and
 * the client's queue read that carries the rows the thread's cards point at.
 * They fail differently and cost the reader the same thing, so they say the
 * same thing — a person cannot act on which fetch it was, and telling them
 * would be plumbing dressed up as information.
 */
export const DECISION_THREAD_READ_FAILED =
  'We could not check whether this conversation is waiting on you. Nothing has been decided without you — we just could not read the approvals back right now.';

/**
 * The pending-GRANTS read (TASK-373) failed — the Today fetch that reads back
 * capability grants raised while the workspace was closed.
 *
 * A separate string from `DECISION_READ_FAILED` because it names a different
 * fact about a different read: the decisions list and the grants list are two
 * fetches with two producers, and one can fail while the other succeeds. When
 * the decisions read is fine but this one is not, the queue still shows its
 * rows — what this sentence has to guard is the headline above them, which
 * must never read "nothing is waiting" while a grant may be. Same register as
 * its sibling: what happened, the reassurance that survives the outage (the
 * wall holds server-side — an un-answered grant connects nothing), and the
 * retry is the reader's.
 */
export const GRANT_READ_FAILED =
  'We could not check whether an agent is waiting for your OK. Nothing has been allowed without you — we just could not read it back right now.';

/**
 * How close an expiry has to be before the row mentions it. A deadline three
 * days out is not a fact anybody needs while triaging, and a line on every row
 * is a line nobody reads.
 */
export const EXPIRY_HINT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * How long an open decision has left, in plain words — or `null` when saying so
 * would be noise or a guess.
 *
 * Doing nothing is a choice here, and it is the one whose consequence is
 * invisible: an expired decision cannot be approved at all, only asked again. A
 * first-timer has no way to know that from a row that just sits there.
 *
 * Returns `null` for an unparseable date and for one already past — "expires in
 * -2 hours" is worse than silence, and a row that is somehow open past its own
 * expiry is a state we should not narrate.
 */
export function expiresSoonNote(d: Decision, now: number = Date.now()): string | null {
  const at = Date.parse(d.expiresAt);
  if (Number.isNaN(at)) return null;
  const left = at - now;
  if (left <= 0 || left > EXPIRY_HINT_WINDOW_MS) return null;
  const hours = Math.round(left / 3_600_000);
  const when =
    hours < 1
      ? 'in under an hour'
      : hours === 1
        ? 'in about an hour'
        : `in about ${hours} hours`;
  return `If nobody answers, it expires ${when} and has to be asked again.`;
}

/**
 * How a resolved row reads.
 *
 * `null` for a row that is still open: `pending` and `stale` are questions, not
 * receipts, and the caller renders the question instead.
 */
export interface DecisionOutcome {
  /** The sentence. One line, always present. */
  line: string;
  /**
   * A quieter second line, for the states a first-timer will not expect. Null
   * where the first line already says everything — an explanation nobody needs
   * is just noise between them and the next row.
   */
  note: string | null;
  /**
   * What the row's dot means. `done` is the only value that claims the thing
   * happened, so it is used only where it did.
   */
  tone: 'done' | 'quiet' | 'bad';
}

/**
 * True while an approved action has been authorised but has NOT been performed
 * yet — a call whose host replay, or hand-over to the agent (TASK-574), waits for the undo window to close, routine operations included (TASK-941).
 *
 * For those few seconds the status says `executed` because the AUTHORISATION is
 * final, and the row must not read as though the email went. This is the check
 * that keeps those two facts apart.
 */
export function isAboutToHappen(d: Decision, now: number = Date.now()): boolean {
  if (d.pendingUntil === null) return false;
  const at = Date.parse(d.pendingUntil);
  return !Number.isNaN(at) && at > now;
}

/** Identity comes from the stored-call projection, independently of consent. */
export function isRoutineDecision(d: Decision): boolean {
  return d.routineOperation != null;
}

export function decisionOutcome(
  d: Decision,
  now: number = Date.now(),
): DecisionOutcome | null {
  if (d.approvalScope === 'agent-routines' && d.consentDeliveryState && d.consentDeliveryState !== 'none') {
    const line = d.consentDeliveryState === 'pending' ? 'Routine permission is waiting to be delivered.'
      : d.consentDeliveryState === 'failed' ? 'Routine permission could not be delivered.'
      : d.consentGranted === true ? 'Routine permission delivered.'
      : d.consentGranted === false ? 'Routine permission was not granted.'
      : 'Routine permission delivery completed.';
    const note = d.routineOutcome === 'succeeded' ? 'The original routine change completed.'
      : d.routineOutcome === 'failed' ? 'The original routine change failed.'
      : d.status === 'expired' ? 'The original request expired and was not run.'
      : 'The original routine change has not completed.';
    return { line, note, tone: d.routineOutcome === 'failed' || d.consentDeliveryState === 'failed' ? 'bad' : d.routineOutcome === 'succeeded' ? 'done' : 'quiet' };
  }
  if (isRoutineDecision(d) && (d.status === 'executed' || d.status === 'approved-pending-agent')) {
    if (d.routineOutcome === 'succeeded') return {
      line: d.routineOperation === 'routine_fire_now' ? 'The routine run was accepted.' : 'The approved routine operation completed.',
      note: null, tone: 'done',
    };
    if (d.routineOutcome === 'failed') return { line: 'The approved routine operation failed.', note: null, tone: 'bad' };
    // TASK-941. In its undo window nothing has run, as for any other approval. A recorded
    // outcome above still wins: it was observed, and the clock is only a forecast.
    if (isAboutToHappen(d, now)) return { line: DECISION_GOING_OUT, note: DECISION_GOING_OUT_NOTE, tone: 'quiet' };
    return { line: DECISION_UNDERWAY, note: DECISION_UNDERWAY_NOTE, tone: 'quiet' };
  }
  switch (d.status) {
    case 'pending':
    case 'stale':
      return null;
    case 'executed':
      // The authorisation is final either way; whether the thing has HAPPENED
      // is a different question. The clock says whether it is still to come, and
      // the server says whether the host knows yet how it went.
      if (isAboutToHappen(d, now)) return { line: DECISION_GOING_OUT, note: DECISION_GOING_OUT_NOTE, tone: 'quiet' };
      if (d.outcomePending === true) return { line: DECISION_UNDERWAY, note: DECISION_UNDERWAY_NOTE, tone: 'quiet' };
      return { line: d.approvedText, note: null, tone: 'done' };
    case 'approved-pending-agent':
      if (d.toolRetired === true) return { line: DECISION_TOOL_RETIRED, note: null, tone: 'quiet' };
      if (d.oldSkillQuestion === true) return { line: DECISION_ASK_FOR_SKILL_AGAIN, note: null, tone: 'quiet' };
      return {
        line: DECISION_PENDING_AGENT,
        note: DECISION_PENDING_AGENT_NOTE,
        tone: 'quiet',
      };
    case 'dismissed':
      return { line: d.dismissedText, note: null, tone: 'quiet' };
    case 'failed':
      // The tool-error row is also `outcomeUnknown` (it may have done part of
      // it), so it is asked first.
      if (d.toolReportedError === true) {
        return { line: DECISION_TOOL_ERROR, note: DECISION_TOOL_ERROR_NOTE, tone: 'bad' };
      }
      return d.outcomeUnknown === true
        ? { line: DECISION_OUTCOME_UNKNOWN, note: DECISION_OUTCOME_UNKNOWN_NOTE, tone: 'bad' }
        : { line: DECISION_FAILED, note: DECISION_FAILED_NOTE, tone: 'bad' };
    case 'expired':
      return { line: DECISION_EXPIRED, note: DECISION_EXPIRED_NOTE, tone: 'quiet' };
  }
}

/**
 * Whole seconds of undo left, or 0 when the affordance must not be shown.
 *
 * Two gates, and both have to pass:
 *
 *   1. `d.undoable` — the SERVER's answer to "can this still be taken back at
 *      all". False the moment the call has actually been made, whoever made it.
 *   2. the clock — `UNDO_WINDOW_MS` from the server's `resolvedAt`.
 *
 * The first gate is the one that matters. Offering "Undo" on an action that has
 * already gone out is not a small cosmetic slip: it is a control that promises
 * to unsend an email and cannot, and a person who clicks it walks away believing
 * something that is not true.
 */
export function undoSecondsLeft(d: Decision, now: number = Date.now()): number {
  if (!d.undoable || d.resolvedAt === null) return 0;
  const resolved = Date.parse(d.resolvedAt);
  if (Number.isNaN(resolved)) return 0;
  const left = UNDO_WINDOW_MS - (now - resolved);
  return left <= 0 ? 0 : Math.ceil(left / 1000);
}
