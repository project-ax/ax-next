/**
 * The words a capability grant is asked for in — owned in one place, read by
 * every surface that asks (TASK-350).
 *
 * WHY THIS FILE EXISTS. These strings used to be module-private consts and
 * inline JSX inside `src/components/PermissionCard.tsx`. That was fine while
 * chat was the only surface that could raise a grant. The agent workspace grew
 * its own grant renderer (`GrantRow`) too, and `PermissionCard.tsx` was
 * deleted by TASK-360 along with the rest of chat — so repeating the literals
 * in the second renderer would have left two copies of security-critical
 * text, one of them in a file about to be removed, with nothing keeping them
 * in step. That is the hazard TASK-372 was filed for, one module over; making
 * it twice would have been worse than making it once.
 *
 * So the copy lives here, React-free, and `GrantRow` imports it.
 *
 * NO JOKES IN THIS FILE. Every string here is read at the moment a person is
 * deciding whether to widen what software may do on their behalf, and two of
 * them are read while they are holding a secret. CLAUDE.md's voice guidance
 * says to drop the humour when the subject is security; this is that.
 *
 * THREE DERIVATION FUNCTIONS LIVE HERE TOO (TASK-390), not just constants:
 * `grantTitle` / `grantDescription` / `grantPackagesVisible`. One function per
 * answer, so a second surface that needs the same wording calls it rather than
 * hand-building a copy that drifts.
 */
import { fenceLine } from './fence-line';
import { humanizeId } from './humanize';
import type { PermissionRequest } from '@/server/types';

type ConnectorRequest = Extract<PermissionRequest, { kind: 'connector' }>;
/** The two kinds the three functions below speak for; a connector has its own words. */
export type SkillOrHostRequest = Exclude<PermissionRequest, ConnectorRequest>;

/**
 * THE TITLE IS THE SUBJECT OF THE CONSENT (see `GrantRow.tsx`'s own note).
 */
export function grantTitle(request: SkillOrHostRequest): string {
  if (request.kind === 'host') return `Allow access to ${request.host}?`;
  return `Connect ${humanizeId(request.skillId)}`;
}

/** The longest name a person is shown. */
const NAME_MAX_CHARS = 60;

/** A connector's name as one plain line, or its id when nothing legible is left. */
export function connectorDisplayName(connector: Pick<ConnectorRequest, 'connectorId' | 'name'>): string {
  return fenceLine(connector.name, NAME_MAX_CHARS) ?? humanizeId(connector.connectorId);
}

/** The agent's name as one plain line. `null` (not known here) says "this agent". */
export function grantAgentName(agentName: string | null): string {
  return fenceLine(agentName, NAME_MAX_CHARS) ?? 'this agent';
}

/**
 * The connector card's question. Both names are outside text and a list row's
 * title is one string, so neither can sit in a `<bdi>` here. Pass what
 * `grantAgentName` and `connectorDisplayName` answer: nothing left in those can
 * reorder the words around them.
 */
export function connectorGrantTitle(agent: string, connector: string): string {
  return `Let ${agent} use ${connector}?`;
}

/** The connector card's yes. Its no is `GRANT_REJECT_LABEL`, like every grant's. */
export const CONNECTOR_ADD_LABEL = 'Add';

/**
 * Skill grants only — hosts have no free-text description
 * field. Coalesced to `''` rather than validated, same reasoning as
 * `GrantRow.tsx`'s own comment: a missing description is still an answerable
 * row, just a plainer-looking one.
 */
export function grantDescription(request: SkillOrHostRequest): string {
  return request.kind === 'skill' && typeof request.description === 'string'
    ? request.description
    : '';
}

/** Whether the packages line is shown at all — host grants never show it. */
export function grantPackagesVisible(request: SkillOrHostRequest): boolean {
  if (request.kind === 'host') return false;
  const packages = request.packages;
  return (
    packages != null &&
    ((packages.npm?.length ?? 0) > 0 || (packages.pypi?.length ?? 0) > 0)
  );
}

/**
 * The reassurance line on a skill grant card (`GrantRow`). The host card
 * returns before it is reached and says its own piece
 * (`HOST_WALL_EXPLANATION`), and a connector's card says what access is.
 *
 * `workspace/ApprovalCard.tsx` has said something like this for a while and it
 * is the reason that surface reads as trustworthy: it tells you what the button
 * does, that nothing has happened yet, and that the decision is reversible. The
 * grant card — the one that actually widens what an agent may do — said none of
 * it. Every clause here is true: the grant is durable, nothing is applied until
 * the click, and the skill can be detached later from the Skills tab.
 */
export const GRANT_REASSURANCE =
  'Connecting lets this agent do this from now on. Nothing happens until you ' +
  'choose, and you can change it later in Settings.';

/**
 * Slice 5 — a connector's key or sign-in is the agent's or the workspace's,
 * never the person answering the card, so the card asks for none. SIGNINS-7:
 * the card can't tell a connector already on the agent (only its sign-in
 * missing) from one not added yet, so one sentence covers both and points at
 * the agent's Connectors tab, which fixes either.
 */
export function connectorSetupHint(service: string): string {
  return `Add ${humanizeId(service)} to this agent, or sign it in, from its Connectors tab.`;
}

/**
 * The single trust moment of the product: we are asking for a secret.
 *
 * The field used to be labelled `api_key` with nothing saying where the key
 * goes. This line states the one fact a person hesitating over that field
 * actually wants, and the claim is true — the value posts straight to the host
 * credential store and never reaches the model or the transcript (§10,
 * TASK-35).
 */
export const KEY_SAFETY =
  'We store this key on the server. The agent never sees it, and it never ' +
  'appears in your conversation.';

/** Why the Connect button is disabled, instead of it just sitting there greyed out. */
export const SLOT_HINT = 'Add the key above to continue';

/**
 * The other reason Connect can be off, and the one a person cannot act on by
 * typing. Workspace-only: chat always has an active conversation, but a grant
 * in the Today queue can arrive before the view has resolved which conversation
 * raised it, and `/api/chat/permission-decision` cannot be posted without one.
 *
 * Without this the button was simply dead with no explanation — a control that
 * cannot work and does not say so, the same failure as the first-run dialog's
 * ✕ that silently did nothing (TASK-340 / audit B4).
 *
 * THE ADVICE HAS TO BE THE ACTION THAT WORKS. This first said "Open the agent
 * and try again", which is wrong in a way that would have wasted someone's
 * time: opening the agent sets the ref for FUTURE frames but does not heal the
 * row already sitting in the queue with no conversation on it. Only a re-sent
 * turn raises a fresh frame, which replaces the row in place with the id now
 * set. The common cause of this state is fixed at the source — `pendingReply`
 * now carries the conversation the send created — so this is the residual race,
 * and the sentence points at the one thing that resolves it.
 */
export const GRANT_NO_CONVERSATION =
  'We could not tell which conversation this came from. Send your message ' +
  'again and the agent will ask a second time.';

/**
 * Lead-in for the host list. A bare list of hostnames asks the reader to work
 * out why it is there; say what the list is for before showing it.
 */
export const REACH_LEAD_IN = 'To do this, it needs to reach:';

/**
 * What a package-using grant will do, without the registry hostnames.
 *
 * "Installs npm packages → reaches registry.npmjs.org" is a true sentence that
 * means nothing to most people. What they need to know is that something gets
 * downloaded; which registry it comes from is the grant's business, not theirs.
 */
export const PACKAGES_LINE =
  'It will download some extra software it needs from the internet to do this.';

/**
 * Open-mode banner: the agent wrote this itself, just now, and the person may
 * not have been expecting that. Two nouns, one sentence shape — a shared
 * template would save nothing and read worse.
 */
export const AUTHORED_SKILL_WARNING =
  'Your assistant wrote this skill itself, just now. Connect it only if you ' +
  'were expecting that.';

/**
 * The reactive egress wall. Note the curly apostrophe in "isn’t" — it is the
 * typographic apostrophe used throughout the product's authored copy, and a
 * straight one here would be the only one on the surface.
 */
export const HOST_WALL_EXPLANATION =
  'Your assistant tried to reach a site it isn’t allowed to yet.';

/** Button labels. Shared so the two surfaces cannot drift into saying different things. */
export const GRANT_REJECT_LABEL = 'Not now';
export const GRANT_CONNECT_LABEL = 'Connect';
export const GRANT_CONNECTING_LABEL = 'Connecting…';
export const HOST_ALLOW_ONCE_LABEL = 'Just this once';
export const HOST_ALLOW_ALWAYS_LABEL = 'Always for this agent';
export const HOST_ALLOWING_LABEL = 'Allowing…';

/**
 * Said (as a toast) as a host row leaves, the way a resumed skill grant is
 * (`grantResumedTitle`). They carry no duration — the button already said it —
 * and never the host: it is model-chosen text.
 *
 * "Always for this agent" also says whether the site was KEPT for the agent's
 * later sessions (TASK-1212), and `GrantRow` picks the pair. "Site allowed" is
 * said for "Always" only when it was kept — even after the session had ended,
 * because the agent's next session has the site. When it wasn't kept, the title
 * says how far the Allow got ("Allowed for now" while the session was live,
 * "Nothing changed" once it had ended), and a full list says it is full.
 */
export const HOST_ALLOWED_TITLE = 'Site allowed';
export const HOST_ALLOWED_DETAIL = 'Ask your assistant again and it’ll try.';
export const HOST_ENDED_TITLE = 'Nothing changed';
export const HOST_ENDED_DETAIL =
  'Your assistant had already finished working on that. If it needs the site again, it’ll ask.';
export const HOST_FOR_NOW_TITLE = 'Allowed for now';
export const HOST_LIST_FULL_DETAIL =
  'This agent’s list of allowed sites is full, so this one won’t be kept.';
export const HOST_NOT_KEPT_DETAIL =
  'We couldn’t keep it for next time, so your assistant may ask again.';

/**
 * What "Not now" actually does (TASK-444). Rendered under the button, on every
 * kind of grant, because it is true of all of them.
 *
 * THE LABEL STAYS, AND THIS IS WHAT MAKES IT HONEST. "Not now" reads as a
 * permanent no — a dismissal — and it is not one: the refusal is remembered, so
 * we stop replaying the question, but the moment the agent genuinely needs that
 * capability to get on with something, it asks again. Without this line the two
 * plausible readings ("gone forever" and "it'll nag me on every reload") are
 * both wrong, and the person has no way to tell which we meant.
 *
 * No timer in the sentence, because there is no timer in the behaviour — it is
 * the need that brings the question back, never the clock.
 *
 * Curly apostrophes, for the reason `HOST_WALL_EXPLANATION` above gives: this
 * line is drawn on the same card as that one, and a straight apostrophe here
 * would be the only one on the surface.
 */
export const GRANT_REJECT_HINT = 'We’ll only ask if it’s needed again.';

/**
 * The grant landed and the agent did not pick up again (TASK-374).
 *
 * The behaviour this replaces was SILENCE: the row vanished, the capability was
 * genuinely attached, and the agent sat stopped with nothing on screen saying
 * so or saying what to do. A person who had just been told "connecting lets
 * this agent do this from now on" reasonably read that as "and now it will".
 *
 * Three things have to be true in one sentence, and all three are load-bearing:
 * the connection WORKED (so nobody re-enters a key that is already saved), the
 * agent stopped BEFORE they answered (so this reads as timing rather than as
 * the grant failing), and messaging the agent is what gets it going.
 *
 * ONE SENTENCE FOR EVERY `ResumeFailure` BUT TWO, and the wording is what makes
 * that honest. The two with their own sentence are `read-only` (the Slack one
 * below) and `still-running` (`GRANT_NOT_RESUMED_BUSY`), because there the
 * advice really does differ. The reasons differ in what WE could not do — read the conversation,
 * find a turn in it, post it — and not at all in what the person should do
 * next, so spelling the difference out would ask them to care about our
 * plumbing at the moment they are least able to.
 *
 * It says "send it a message" and NOT "send your message again", which reads
 * better and is false in one branch: `nothing-to-resume` means there was no
 * message of theirs in that conversation to begin with, so "again" would be
 * telling someone to repeat something they never did. The action is the same
 * either way — say something to the agent — so the sentence says the thing that
 * is true in both.
 */
export const GRANT_NOT_RESUMED =
  'Connected. The agent had already stopped by the time you answered, though, ' +
  'and we could not start it again from here — send it a message and it will ' +
  'carry on with this connection in place.';

/**
 * TASK-1093 — the same moment, when the conversation the grant was raised on
 * is a Slack DM thread and refused the re-send. "Send it a message" would be
 * wrong here: a message from this app into that conversation is refused too.
 * Only a Slack thread gets this sentence (`resumeParkedTurn` checks the
 * conversation's origin); a routine's conversation is refused the same way but
 * there is nowhere to go and reply, so it keeps `GRANT_NOT_RESUMED`.
 */
export const GRANT_NOT_RESUMED_ELSEWHERE =
  'Connected. The agent had already stopped by the time you answered, though, ' +
  'and this conversation is in Slack. Reply to it there and it will carry on ' +
  'with this connection in place.';

/**
 * TASK-1150 — the grant landed, and the agent may still be writing a reply in
 * that conversation, so we sent nothing. Several things lead here, and the
 * sentence has to be true of all of them: the reply was still going when we
 * stopped waiting (`RESUME_WAIT_MS`); the stream failed and a re-read shows a
 * live reply; the re-read itself failed, so we could not rule one out; or the
 * reply we followed ended and a different one (a continuation) is now live.
 * Sending the message again then would have replaced that reply, so we didn’t.
 * Hence “may still be”, not “is”. Same action as `GRANT_NOT_RESUMED`, once any
 * reply is done.
 */
export const GRANT_NOT_RESUMED_BUSY =
  'Connected. The agent may still be working on a reply, so we didn’t interrupt it. ' +
  'Once it’s done, send it a message and it will carry on with this connection in place.';

/** Clears the stopped-agent row. It is an acknowledgement, not an action. */
export const GRANT_NOT_RESUMED_DISMISS = 'Got it';

/**
 * The grant landed and the agent DID start again — said out loud, but only
 * where the person cannot already see it happening (TASK-374).
 *
 * The asymmetry is deliberate. Answering a grant in the agent's own thread puts
 * the reply on screen as it streams, and a toast on top of that would be a
 * notification about something the reader is already watching. Answering one in
 * the Today queue has no such view: the row disappears and the agent restarts
 * somewhere else. Without this, the queue's successful case would look exactly
 * like the silence this task set out to fix.
 *
 * The name is a parameter rather than "your agent" because Today can hold
 * grants from several agents and the reader needs to know WHICH one just
 * started. `null` is the fallback for the window before the roster has loaded —
 * rare, since answering a row means the roster drew it, and still better than
 * interpolating `undefined` into a sentence.
 */
export const grantResumedTitle = (agentName: string | null): string =>
  agentName === null
    ? 'Connected. Your agent is picking up where it left off.'
    : `Connected. ${agentName} is picking up where it left off.`;
