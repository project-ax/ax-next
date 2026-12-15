/**
 * ONE RULE for how a failed read is DRAWN — the register, not the words.
 *
 * `lib/http.ts` decided what a failed request SAYS. This decides what it LOOKS
 * LIKE. They are deliberately two files: the sentence has to differ per surface
 * (a whole-queue outage and a single thread's outage are not the same claim —
 * `DECISION_THREAD_READ_FAILED` in `decision-copy.ts` argues at length against
 * sharing strings between surfaces that know different things), while the
 * register has to be the same for the same STATE or a reader learns that red
 * means nothing.
 *
 * IT ALSO NAMES THE STATE (`toReadOutcome`, TASK-296) — you cannot draw a state
 * consistently while every surface decides for itself which one it is in. That
 * is still not choosing words: the outcome is a name, and each surface writes
 * its own sentence from it.
 *
 * WHAT THIS GOVERNS, EXACTLY: an alert that REPORTS A FAILED READ. That is a
 * narrower claim than "every alert in the app", and the narrowing is load
 * bearing rather than a hedge — see the third clause below, which names the
 * surface that would otherwise falsify this file.
 *
 * WHY THIS FILE EXISTS. Three surfaces used to draw the same two facts in two
 * different registers: `TodayView` and `AgentConversation` painted a failed
 * read `destructive`, and the deleted chat UI's `InThreadApprovals` painted it
 * `default`. Each had a defensible local reading and neither was written
 * down, so the next surface needing an error state had a coin to flip. This
 * is the coin, called.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE RULE
 *
 *   `destructive` when nothing further will happen unless the reader acts.
 *   `default` when something is still coming, or when the reader's action is to
 *   sign in rather than to repair.
 *
 * That is the whole thing, and every state falls out of it:
 *
 *   - `expired` → `default`, ALWAYS, no exception. A session that ran out is
 *     not a malfunction. Nothing went wrong, nobody needs to file anything, and
 *     the one move available — sign in again — is not repair. Three surfaces
 *     and two long-standing comments already agree, and `TodayView.test.tsx`
 *     pins it from both sides.
 *
 *   - `failed` with a retry genuinely armed → `default`. Something IS still
 *     coming; the state resolves itself. Only `useConversationDecisions` has
 *     this (`READ_RETRY_DELAYS_MS`, TASK-274 / PR #456), so only it may claim
 *     it. (TASK-274 is the retry. The earlier TASK-276 is a different event —
 *     it split `DecisionReadError` into `expired` vs `failed` in the first
 *     place, which is what gave the retry something to key on.)
 *
 *   - `failed` with no retry, or a retry budget spent → `destructive`. The read
 *     is terminal until the reader clicks. That is `TodayView` and
 *     `AgentConversation` on their FIRST failure — `useDecisionQueue` has no
 *     automatic retry at all, and TASK-274 deliberately did not give it one.
 *
 *   - `gone` → `destructive`, and NO retry affordance. A 404: deleted, or never
 *     yours. Nothing further happens and no action repairs it, so it fails the
 *     `default` test on both clauses. The precedent is already in the tree —
 *     `AgentView` draws an unopenable past conversation exactly this way, red
 *     with no button — and a "Try again" here would be a control that cannot
 *     work, which is the offer TASK-276 spent a whole card removing. No
 *     decisions surface produces this kind today. It is here because
 *     `AgentView` needs it next, and a kind invented at the call site is how a
 *     seventh register becomes an eighth.
 *
 * THE THIRD CLAUSE — a withheld control is not a failure report.
 *
 *   A notice that stands in for a control we deliberately REMOVED, where
 *   nothing the reader holds is at risk and the read is still retryable, is
 *   `default` — even though nothing further is coming.
 *
 * This clause is not a hedge added to make the rule unfalsifiable. It is here
 * because a surface already in the tree contradicts the two clauses above, and
 * it is not the surface in the wrong: `AgentMemory.tsx`'s `RulesWithoutEditor`
 * draws a failed read of the rules editor NEUTRAL. Its own docstring gives the
 * reason — the editor is withheld so nobody types into a blank box and saves
 * over rules that are still safely on disk. The same file draws a failed WRITE
 * `destructive` (`RulesEditor`'s save error). So the neutral one is deliberate.
 *
 * (Those two used to be cited by line number, and the citations rotted twice —
 * once when `RulesUnreadable` was renamed to `RulesWithoutEditor`, and again
 * when TASK-417 grew the file by ninety lines. Symbol names survive an edit;
 * line numbers do not, and a stale pointer in a rationale file is worse than
 * no pointer because it reads as verified. Same reason the two surfaces at the
 * bottom of this docstring are named rather than numbered.)
 *
 * A FOURTH STATE, added by TASK-417, and the reason the third clause needed
 * widening rather than just a new example.
 *
 *   `unavailable` → `default`, and NO retry affordance. This deployment has no
 *   producer for the read at all.
 *
 * Read literally, the third clause did not cover it: it requires the read to be
 * "still retryable", and this one never will be. But `destructive` would be
 * wrong for the same reason it is wrong for `expired` — nothing malfunctioned,
 * nothing of the reader's is at risk, and no action of theirs repairs it,
 * because there is nothing to repair. It is a deployment that does not do this
 * thing. So the clause now reads: still retryable, OR never retryable because
 * there is no producer. What it still excludes is the middle case the clause
 * was written to exclude — a read that COULD have worked, failed, and has no
 * way back. That is `gone`, and it stays red.
 *
 * The no-retry half is not decoration. `AgentMemory`'s `unavailable` branch
 * suppresses both the button and the words "try again", because TASK-417 was
 * filed against a tab that offered a retry over a deployment with no memory
 * backend to come back to. A control that cannot work is the failure mode; a
 * SENTENCE that cannot come true is the same failure mode without the button.
 *
 * THE LINE BETWEEN THAT AND THE IN-THREAD CARD is an unmet OBLIGATION, and it
 * is what keeps this clause from swallowing the ruling above. The spent-budget
 * approvals card asserts that somebody is waiting on this reader: an obligation
 * that is theirs, unmet, and now unreachable — `destructive`. The rules editor
 * asserts nothing of the kind; there is no obligation, nothing at risk, and the
 * next read may well work. So: neutral only when ALL of — a protective
 * substitution, nothing the reader holds at risk, still retryable, and no
 * obligation left unmet. Miss any one of those and it is a failure report.
 *
 * TWO MORE SURFACES SIT OUTSIDE THIS FILE ALTOGETHER, noted so the next reader
 * does not mistake them for drift. `WorkspaceShell.tsx`'s whole-page error is
 * the only full-page error state and is not an `<Alert>` at all — a bare `div`
 * + `h1`, so it has no variant to agree or disagree with. `AgentRail.tsx`'s
 * `unrestrictedTools` notice is neutral-with-an-icon for a capability WARNING
 * (nothing limits this agent's tools), which is not a failed read and has
 * nowhere else to go: the register has no warning tier (the shadcn
 * `ui/alert.tsx` it was written for offered none; S8-1 deleted it, and the
 * register now speaks `Notice`'s `info`/`danger` through `readNoticeTone`).
 *
 * THE HONEST COUNTERARGUMENT, recorded because it nearly won. Painting the
 * in-thread card red turns its heading — 'Your assistant is waiting on you' —
 * red too: the shadcn `ui/alert.tsx` this was written for recoloured the whole
 * body (deleted in S8-1; the package `Notice` paints `danger` now). A hold existing is
 * normal, not a fault, and red arguably misattributes to it. It loses on this:
 * once the retry budget is spent, that reader is in precisely the state a
 * `TodayView` reader is in on their first failure — a hold exists, we cannot
 * read it, and nothing more happens until they click. Same state, same
 * register. The red is not about the title; it is about the unreadable queue
 * underneath it.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * AND THE TITLE RULE, which is NOT derivable from the above and so is written
 * here rather than left to be re-derived wrongly:
 *
 *   An error alert gets an `AlertTitle` only when the surface holds POSITIVE
 *   EVIDENCE for the claim that title makes.
 *
 * `DECISION_READ_FAILED_TITLE` asserts that a hold exists. `AgentConversation`
 * may say it because it gates on a live `decisionRaised` frame seen this
 * page-load; `TodayView` has no such gate, so it has no title. That asymmetry
 * is the rule working, not drift, and it is NOT something to harmonize. Adding
 * a title to a surface that cannot back it is the exact defect this epic keeps
 * closing. The naive tidy-up is to give every alert a heading. Do not.
 *
 * Corollary for a surface drawing an error OVER live content it can still see:
 * it holds no evidence about the content it failed to load, so it gets no
 * title.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHAT THIS FILE DOES NOT DO: choose words. Two surfaces reporting one event
 * still say it differently on purpose, and sharing the register is what buys
 * them that freedom.
 */

import { HttpError } from './http';

/**
 * Why a read did not produce what the surface asked for.
 *
 * Three kinds, because three different people have to do three different
 * things: `expired` is the reader's to sign back into, `failed` is ours to
 * retry, and `gone` is nobody's — the thing is not there.
 *
 * THE TARGET MAPPING onto `HttpError.status` from `lib/http.ts` (which
 * `WorkspaceApiError` extends) is: 401 → `expired`, 403 and 404 → `gone`,
 * everything else → `failed`. 403 joins `gone` because the consequence is
 * identical from where the reader sits — there is nothing here for you and no
 * retry changes that — even though `http.ts` keeps a separate SENTENCE for it.
 * Register and copy split here on purpose.
 *
 * AND IT IS NOW WIRED. `toReadOutcome` below is that mapping, and `AgentView`
 * is the first surface to branch on all three kinds (TASK-296). The classifier
 * lives here, immediately under the paragraph that rules it, so the rule and
 * the code implementing it cannot drift — the previous revision of this
 * comment described the 403/404 arm in the PRESENT TENSE while nothing
 * produced it, which is the exact defect this epic keeps closing.
 *
 * TWO CLASSIFIERS STILL HAND-ROLL THEIR OWN, and they are not the same case.
 *
 * `toUserFilesError` in `user-files.ts` splits on 503 to say "no file area
 * in this deployment" — a status this file has no reading of at all,
 * mapped to a kind (`unavailable`) that is not a `ReadOutcome`. It is a
 * genuinely different axis, not drift, and folding it in here would mean
 * inventing a kind for one surface's deployment story. Its real gap is that it
 * has no `expired` kind, so the Files tab still offers a retry on a 401 — named
 * in TASK-296's card as flagged-not-carded, and left to the sibling card.
 *
 * `toDecisionReadError` in `workspace-decisions.ts` is the closer call: it
 * narrows to a two-kind `DecisionReadError` (`expired` | `failed`) on the same
 * axis this file rules. It stays two-kind deliberately rather than by
 * oversight, because no decisions route answers 403 or 404 for a queue read —
 * a `gone` arm there would be a branch nothing can reach, and every decisions
 * consumer (`TodayView`, `AgentConversation`) would have to grow copy for a
 * state none of them can be shown. It stays two-kind until a route produces
 * a third.
 */
export type ReadOutcome = 'expired' | 'gone' | 'failed';

/**
 * A caught error → the outcome a surface reports. The producer for the mapping
 * ruled above.
 *
 * ONLY AN `HttpError` CARRIES A STATUS, so nothing else can classify as
 * anything but `failed`. Everything else arriving here is a browser string
 * (`Failed to fetch`), a `WorkspaceShapeError` (a 200 whose body we could not
 * read), or a bug in our own code — and each of those is a blip worth
 * offering to retry, which is what `failed` means.
 *
 * WHY THE `expired` ARM IS WORTH HAVING EVEN THOUGH IT RARELY PAINTS.
 * `httpFetch` latches `sessionExpiredActions.expired()` on any 401 RESPONSE,
 * and `App.tsx` swaps the whole app for `<LoginPage />` once that latch is set,
 * so a surface usually never gets to draw its expired state. Classifying it
 * anyway is not belt-and-braces for its own sake: the alternative is reporting
 * a signed-out session as a server blip with a "Try again" on it, which is the
 * wrong answer at precisely the moment the latch has failed to reach us.
 */
export function toReadOutcome(e: unknown): ReadOutcome {
  if (!(e instanceof HttpError)) return 'failed';
  if (e.status === 401) return 'expired';
  if (e.status === 403 || e.status === 404) return 'gone';
  return 'failed';
}

/**
 * The two registers, named after the variants the shadcn `ui/alert.tsx` offered
 * (deleted in S8-1). There is no warning tier. `registerNoticeTone` maps them to
 * the package `Notice`'s `info` and `danger`.
 */
export type AlertRegister = 'default' | 'destructive';

/**
 * The register for a failed read. See the rule at the top of this file.
 *
 * NO `withheld` PARAMETER, deliberately. The third clause decides whether a
 * surface is reporting a failure AT ALL — i.e. whether it calls this function —
 * so it cannot be an argument to it. A withheld-control notice just renders a
 * neutral `<Alert>` and never comes here. (`AgentMemory` is the only one today
 * and it is pinned by its own test.) A flag would invite the opposite reading:
 * that a failure report can be talked down into neutral by passing `true`.
 *
 * `retrying` is a claim about the CODE, and may only be passed by a caller
 * whose code is actually doing it — the same discipline
 * `DECISION_READ_RETRYING` follows. Callers with no retry mechanism omit it,
 * which is why the quiet default is `false`: a forgotten argument softens
 * nothing, it just reports the failure as terminal, which it then is.
 */
export function readAlertVariant(
  kind: ReadOutcome,
  opts?: { retrying?: boolean },
): AlertRegister {
  if (kind === 'expired') return 'default';
  if (kind === 'gone') return 'destructive';
  return opts?.retrying === true ? 'default' : 'destructive';
}

/**
 * The same ruling, spoken in `@project-ax/ui`'s words: `default` is the quiet
 * `info` tone, `destructive` is `danger`. For `AsyncState`'s `error.tone` (and
 * `Notice`) so the register stays one rule while the component changes.
 */
export function readNoticeTone(kind: ReadOutcome, opts?: { retrying?: boolean }): 'info' | 'danger' {
  return registerNoticeTone(readAlertVariant(kind, opts));
}

/**
 * A register somebody already holds (a failure object carrying `default` or
 * `destructive`, such as a failed write's) spoken in `@project-ax/ui`'s words.
 * Same two-way mapping as `readNoticeTone`, for callers that no longer have the
 * outcome it was decided from.
 */
export function registerNoticeTone(register: AlertRegister): 'info' | 'danger' {
  return register === 'default' ? 'info' : 'danger';
}
