import { cleanPromptSubject, mrkdwnEscape, neutralizeSlackControls } from './format.js';
import type { SkillReach } from './turn-registry.js';

/**
 * Everything the bot says in Slack on its own behalf. Nothing else in this
 * package may compose Slack-facing words: one place to read them all, and
 * model text never decides what the bot says for itself.
 *
 * A failed turn's sentence for its reason is the one exception (TASK-1250).
 * It is the web app's own sentence, from `@ax/core/turn-error-text`, so
 * both surfaces say the same thing about the same failure, and
 * `turn-error-line.ts` picks it. Only the `turnError*` lines here are
 * Slack's words for a reason: the few whose web sentence points at a
 * web-app screen.
 *
 * No line names the product. A deployment is white-labeled through Branding
 * (the bot's own name defaults to the branding name), so the place people
 * sign in and make agents is "the web app", linked to the public origin.
 * Every line is host-authored and never holds `<!`, `<@`, `<#` or a bare
 * `@here`, `@channel` or `@everyone`: the bot never pings anyone, a name
 * from outside included (copy.test.ts).
 *
 * The `channel*` lines (with `queueFull`, `turnFailed`, TASK-1167's
 * `botUnavailable` and TASK-1186's `sharedBotInChannel`) can reach a channel
 * mention's sender privately, before its turn starts or in place of one
 * (router.ts); `botUnavailable` also answers a click on an attended prompt whose bot can't
 * read channels (answers.ts, TASK-1188). The `prompt*` and `decision*` lines surround an approval
 * prompt (blocks.ts). Both go out as mrkdwn, not Markdown (but for the
 * prompt's two button labels, which are plain_text): a link is a bare URL,
 * and no line holds a `<` or `>` of its own (mrkdwn reads `<…>` as a link).
 * A name from outside goes through `shown`. A prompt's subject is never a
 * COPY line: it is outside text, shown as `plain_text` (format.ts
 * `cleanPromptSubject`). Two lines frame
 * outside text as a subject, raw, cleaned where it is drawn: `hostSubject`
 * (a host past the egress proxy's HOST_RE, permission-prompts.ts) and
 * `skillSubject` (a catalog skill's id, the hosts it reaches and its
 * description, which can hold anything). Neither is ever mrkdwn, a
 * notification or a log.
 *
 * The `botRequest*`, `botLive*` and `botDeclined*` lines are a bot request's
 * DMs (TASK-1170; blocks.ts `botRequestBlocks`, bot-request-dms.ts). The
 * admin DM's `botRequestSubject` frames outside names (the requester, the
 * bot, the agent) as a subject, raw, cleaned where it is drawn: plain_text,
 * never mrkdwn, a notification or a log. `botRequestAsked` is its
 * notification and names nobody. The owner notices go out as mrkdwn through
 * `shown`.
 *
 * `memoryNotice` is the one line an agent's own bot posts in a channel for
 * everyone there (TASK-1203; memory-notice.ts): top-level, as mrkdwn text.
 * It names no team: anyone who talks to the bot can read its memory.
 *
 * No line names a team (TASK-1248): a personal agent shared with other
 * people has its own bot, its owners manage it, and its outsiders' calls
 * wait for the owner who set it up, as a team agent's do for its team
 * admin. So a line says "an agent", "someone who manages me", "the person
 * who set you up", true of both (copy.test.ts).
 */

/**
 * A name from outside (an agent's, a channel's, a bot's @handle) or the
 * configured origin, as mrkdwn text: neutralized like any other outgoing
 * text, then escaped, so it can't open a link, a mention or a broadcast. In
 * that order: escaped first, mrkdwn's own `&lt;` would reach the neutralizer
 * as the start of an entity, and its mark would make Slack show `&lt;` where
 * the name has a `<`. `before` is what the line puts right before the name:
 * after a line's own `@`, a handle `here` would finish a broadcast, so it is
 * marked as one (format.ts `neutralizeSlackControls`).
 */
const shown = (text: string, before = ''): string => mrkdwnEscape(neutralizeSlackControls(text, before));

/** `a`, `a and b`, `a, b and c`: in the order given, each as given. */
function listed(items: readonly string[]): string {
  const last = items.length - 1;
  return last < 1 ? items.join('') : `${items.slice(0, last).join(', ')} and ${items[last]}`;
}

/**
 * `skillSubject`'s clause for what a skill reaches (its hosts, and one
 * sentence when it downloads packages, never which: the web app's grant row
 * doesn't name them either), or null when there is nothing to name.
 */
function reachClause(reach: SkillReach): string | null {
  const downloads = 'will download some extra software from the internet';
  if (reach.hosts.length === 0) return reach.downloads ? `which ${downloads}` : null;
  const hosts = `which needs to reach ${listed(reach.hosts)}`;
  return reach.downloads ? `${hosts}, and it ${downloads}` : hosts;
}

export const COPY = {
  notMapped: (origin: string) =>
    `I couldn't match your Slack account to an account in [the web app](${origin}). ` +
    'Sign in there once with your work account, then send your message again.',
  noAgent: (origin: string) =>
    `You don't have a personal agent in [the web app](${origin}) yet. ` +
    'Make one there, then send your message again.',
  /*
    A DM from someone whose own personal agents are all shared with other
    people (TASK-1248): a shared agent answers no DMs, so they aren't told to
    make one. It says where they can still reach one: a channel its own bot
    is in, or the web app.
  */
  agentsShared: (origin: string) =>
    "Your agents are shared with other people, so they don't answer direct messages. " +
    `Mention one in a channel it's in, or talk to it in [the web app](${origin}).`,
  filesUnsupported:
    "I can't read files in Slack yet. Send your message as text, or share the file with me in the web app.",
  queueFull:
    "I'm still working on your earlier messages in this thread. Send this one again after I reply.",
  busy: "I'm busy with something else in this conversation. Try again in a moment.",
  turnFailed: "Something went wrong and I couldn't finish. Try again in a moment.",
  /*
    A failed turn's own lines (turn-error-line.ts). A failed turn otherwise
    says the web app's sentence for its reason; each of these replaces one
    that points at a web-app screen ("in Settings", "Open Connectors"), for
    the reasons a live Slack turn can fail with. Each keeps the web's first
    sentence word for word (copy.test.ts). They end a turn's reply, which is
    Markdown, so Open Connectors is a Markdown link, as Today is in
    `heldForSender`: to the agent's Connectors settings, the page the web's
    own button opens, built by the host.
  */
  turnErrorProvider:
    'This agent can’t run right now — the AI service it uses isn’t set up on this server. An admin can fix this in the web app’s Settings.',
  turnErrorReconnect: (connectorsLink: string) =>
    `One of this agent’s connectors needs you to sign in again. [Open Connectors](${connectorsLink}) in the web app, reconnect it, then retry.`,
  turnErrorReconnectMany: (connectorsLink: string) =>
    `Some of this agent’s connectors need you to sign in again. [Open Connectors](${connectorsLink}) in the web app, reconnect each one, then retry.`,
  emptyReply: "I didn't have anything to add.",
  artifactLink: (link: string) => `I made something you can open in the web app: [Open it](${link})`,
  /*
    A call the turn held for approval (reply-stream.ts `held`). Neither line
    names the tool, its connector or the person: they take nothing but the
    Today link. `heldForOwner` ends an outsider's turn, which runs as the
    bot's requester (the person who set it up, or claimed it since): the
    call waits in their Today, and the reader can't approve it, so it links
    nowhere. `heldForSender` ends a turn whose writer can use the agent (a
    DM, or an attended channel turn): the call waits in their own Today.
  */
  heldForOwner:
    "I need my owner's OK before I can do part of this. I've asked them, and nothing will happen until they approve it.",
  heldForSender: (todayLink: string) =>
    `I need your OK before I can do part of this. Approve it in [Today](${todayLink}). Nothing will happen until you do.`,
  /*
    The same ask when the turn posts a prompt for the call (blocks.ts): it
    ends the reply, and the prompt under it carries the buttons and Today's
    link. It is also the prompt's notification text, and stands in for a
    subject with nothing printable left, so it links nothing and names
    nothing.
  */
  heldAsked: 'I need your OK before I can do part of this.',
  statusDefault: 'Working',

  // ── An approval prompt (blocks.ts; mrkdwn, except the two button labels) ──
  /*
    A call held in a DM or an attended channel turn gets a prompt in the
    thread: its subject (outside text, never one of these lines), Allow and
    Deny (`promptAllow`, `promptDeny`: plain_text labels), then
    `promptOnlyAsker` and `promptToday` as context. Once answered or closed,
    the buttons give way to one `decision*` line or `promptClosed`.
    `promptOnlyAsker`, `promptGone`, `promptFailed` and `promptStillWorking`
    also answer a click privately. None names the person, the agent or the tool, and a link is a
    bare URL that ends its line.
  */
  promptAllow: 'Allow',
  promptDeny: 'Deny',
  promptOnlyAsker: 'Only the person who asked can answer this.',
  promptToday: (todayLink: string) => `You can also answer it in Today: ${shown(todayLink)}`,
  promptGone: (todayLink: string) =>
    `This isn't waiting here anymore. If it still needs an answer, it's in Today: ${shown(todayLink)}`,
  promptFailed: "Something went wrong and I couldn't record your answer. Try again in a moment.",
  // An answer past its deadline may still land, so the prompt stays taken: no "try again" here.
  promptStillWorking: "This is taking longer than usual. I'm still working on your answer, so there's no need to click again.",
  promptClosed: "This can't be answered here anymore.",
  decisionAllowed: "Allowed. I'll pick it up in a moment.",
  decisionDone: 'Allowed, and done.',
  decisionAllowedNextTime: "Allowed. Ask me again and I'll do it.",
  decisionDenied: "Denied. I won't do it.",
  decisionExpired: 'This request expired, so nothing happened.',
  decisionChanged: (todayLink: string) =>
    `Things changed since I asked, so nothing happened. The details are in Today: ${shown(todayLink)}`,
  decisionFailed: (todayLink: string) => `Allowed, but it didn't work. The details are in Today: ${shown(todayLink)}`,
  // An abandoned replay (not a service's own error): nobody can say whether it finished, so no "didn't work".
  decisionInterrupted: (todayLink: string) =>
    `Allowed, but it was interrupted, so I can't tell whether it finished. Check Today before trying again: ${shown(todayLink)}`,
  decisionNotRun: (todayLink: string) =>
    `I couldn't do that just now. You can try again from Today: ${shown(todayLink)}`,

  // ── A host the sandbox was refused (permission-prompts.ts) ─────────────────
  /*
    `hostSubject` is the prompt's subject, plain_text: only ever a host that
    passed HOST_RE (lowercase letters, digits, dots and dashes), never mrkdwn.
    It says before the click that an Allow lasts (TASK-1208). The others
    take the buttons' place once the asker has answered. Allow lets the host
    through for the conversation's live sandbox session, then keeps it on
    the agent's allowed sites (the web app's "Always for this agent"), even
    when that session has already ended: `hostAllowed`. The site is the
    agent's, so on a team agent, or a personal agent shared with other
    people, it covers everyone who uses it (TASK-1212, TASK-1248), which
    is what "stays allowed" and "from now on" say. When it can't be
    kept, `hostAllowedForNow` (let through for the live session only) or
    `hostEnded` (Allow on a session already gone). When the agent's list of
    allowed sites is full, `hostAllowedListFull` or `hostEndedListFull` say
    that is why, so nobody retries it hoping it sticks. Neither names who
    can make room: the answer doesn't know whether the asker manages the
    agent. A session ends when it idles (or when a skill's Allow retires
    it) while the chat goes on, so no line says "this chat". Nothing about
    a blocked host waits in Today, so none of them links there.
  */
  hostSubject: (host: string) => `Wants to connect to ${host}. Once allowed, it stays allowed.`,
  hostAllowed: "Allowed from now on. Ask me again and I'll try it.",
  hostAllowedForNow: "Allowed for now. Ask me again and I'll try it.",
  hostEnded: "I'd already finished working on that, so nothing changed. If I need it again, I'll ask.",
  hostAllowedListFull:
    "Allowed for now, but my list of allowed sites is full, so I can't keep it. Ask me again and I'll try it.",
  hostEndedListFull: "I couldn't keep it: my list of allowed sites is full. If I need it again, I'll ask.",
  hostDenied: "Okay. I won't connect to it.",

  // ── A catalog skill the agent asked to use (permission-prompts.ts) ─────────
  /*
    `skillSubject` is the prompt's subject, plain_text: the skill's id, then
    what it reaches (its card's hosts, and one sentence when it downloads
    packages), then the catalog skill's description as its card carries it,
    all raw (the draw cleans the whole subject, once). The reach comes
    BEFORE the description, so the subject's cap (PROMPT_SUBJECT_MAX) can
    only ever cut the description, never a host. Hosts are offered for Allow
    only when each passes HOST_RE and the subject up to the description
    reads the same once cleaned (permission-prompts.ts `skillPromptFor`);
    otherwise the subject leaves the reach out, and the person is sent to
    the web app, which shows it whole. A reach with nothing in it (or none
    given) reads as before. The id is no model text: the card only
    fires after `skills:get` finds an exact catalog match, and a catalog id
    is a manifest name, `^[a-z][a-z0-9-]{0,63}$` (skills-parser NAME_RE; the
    broker's own SKILL_ID_RE is wider, and allows dots). It is still cleaned
    and drawn as plain_text with the rest, never trusted for its shape. The id is what tells two skills with the same, or
    no, description apart. A description with nothing printable in it reads
    as a sentence of its own, not as a colon with nothing after it. Allow
    attaches the skill for the person, and nothing reruns their message, so
    `skillAllowed` asks them to send it again. A skill card waits in Today
    too, so the two that send the person to the web app link Today.
    `skillNeedsWeb` stands where the buttons would be when Slack can't take
    the request (a key to enter, which Slack never collects, or a reach it
    can't show whole);
    `skillFailed` replaces them when an Allow couldn't connect it.
  */
  skillSubject: (skillId: string, description: string, reach?: SkillReach) => {
    const lead = `Wants to start using the ${skillId} skill`;
    const clause = reach === undefined ? null : reachClause(reach);
    const blank = cleanPromptSubject(description) === '';
    if (clause === null) return blank ? `${lead}.` : `${lead}: ${description}`;
    return blank ? `${lead}, ${clause}.` : `${lead}, ${clause}. ${description}`;
  },
  skillAllowed: "Connected. Send your message again and I'll use it.",
  skillDenied: "Okay. I won't use it.",
  skillNeedsWeb: (todayLink: string) =>
    `This one needs a key or a closer look first. Finish it in the web app: ${shown(todayLink)}`,
  skillFailed: (todayLink: string) => `I couldn't connect it from here. Finish it in the web app: ${shown(todayLink)}`,

  // ── A connector the agent asked to use (permission-prompts.ts) ─────────────
  /*
    `connectorSubject` is the prompt's subject, plain_text: the connector's
    name, or its id when nothing in the name can be printed. The name is
    whatever the person who made the connector typed, so it is raw here and
    cleaned where it is drawn. An added connector stays on the agent, for
    everyone who uses it, so the subject says that it stays. The answers
    follow the skill's: nothing reruns the message, and the card waits in
    Today too. `connectorNeedsWeb` stands where the buttons would be when
    adding it takes a sign-in or a key, neither of which Slack collects, or
    when this deployment can't add one from Slack.
    `connectorNotAllowed` is for an asker who can't change this agent's
    connectors any more: the web app would refuse them too, so it links
    nowhere.
  */
  connectorSubject: (connectorId: string, name: string) =>
    `Wants to use ${cleanPromptSubject(name) === '' ? connectorId : name}. Once allowed, it stays added.`,
  connectorAllowed: "Added. Send your message again and I'll use it.",
  connectorDenied: "Okay. I won't use it.",
  connectorNotAllowed: 'Only someone who manages me can add it, so nothing changed.',
  connectorNeedsWeb: (todayLink: string) =>
    `This one needs a sign-in, a key or a closer look first. Finish it in the web app: ${shown(todayLink)}`,
  connectorFailed: (todayLink: string) => `I couldn't add it from here. Finish it in the web app: ${shown(todayLink)}`,

  /*
    After a turn's prompts, when it asked for more skills and connectors than
    one reply posts prompts for (PERMISSION_PROMPTS_PER_TURN_MAX; TASK-1155):
    how many weren't shown, and that they wait in Today. Posted as
    markdown_text, so Today is a Markdown link, as in `heldForSender`. Names
    none of them: it's a count and the host-built link, so no outside text
    reaches it.
  */
  moreInToday: (count: number, todayLink: string) =>
    count === 1
      ? `I also asked for one more thing that I couldn't show here. It's waiting for you in [Today](${todayLink}).`
      : `I also asked for ${count} more things that I couldn't show here. They're waiting for you in [Today](${todayLink}).`,

  // ── A channel mention's private lines (mrkdwn, shown only to its sender) ──
  /*
    A mention of the shared bot in a channel (TASK-1186; design §4b.1): the
    shared bot answers DMs only, and a shared agent (a team agent, or a
    personal agent shared with other people, TASK-1248) answers in a channel
    through its own bot, once someone invites it there. Said in place of a
    turn, to an admitted sender alone, in any channel. A mention can't tell
    a group DM or a private channel from a public one, so it names no
    channel, agent or bot.
  */
  sharedBotInChannel:
    "I don't answer in channels. To talk to your own agent, send me a direct message. " +
    'To bring an agent into this channel, invite its own bot with /invite.',
  /*
    A bound channel Slack no longer allows (TASK-1184): archived or shared
    with another company since an agent's own bot first answered
    there, or a private channel a bot Allowed before
    `groups:read` (TASK-1188) can't read: Rebuild fixes that one. Checked when each turn starts. The turn that finds
    it disconnects the channel and says this once, to its sender. Archived
    and deleted channels take no line at all, so it names the two cases
    someone can read it in. It names nothing else.
  */
  channelNoLongerAllowed:
    "I've stopped answering in this channel: it's shared with another organization now, or I can't read it any more. " +
    'I only answer in channels of this workspace. If this is a private channel, someone who manages me may need to set me up again.',
  channelBusy: "I'm busy with other questions in this channel. Try again in a minute.",
  /*
    An agent's own bot (TASK-1167) whose requester can't vouch for its
    channels' outsiders anymore: they no longer manage the agent (a team
    admin of a team agent's team, an owner of a shared personal agent,
    TASK-1248), or are gone. An outsider's turn would run as them, so none
    runs until someone who manages the agent claims the bot in the web app;
    members are still answered. Every admitted sender reads it when the
    agent itself is gone, or when the bot's own token can't read public
    channels any more (TASK-1184), at a mention or at a click on an attended
    prompt (TASK-1188): no retry fixes either, someone who manages the agent
    must look.
  */
  botUnavailable: "I can't answer you here right now. Someone who manages me needs to check my settings in the web app.",

  // ── A channel's memory notice (TASK-1203; memory-notice.ts; mrkdwn, top-level, for everyone there) ──
  /*
    Posted once per binding, top-level in the channel (no thread), on the
    first turn in a newly bound channel, or in one bound before this notice
    existed (design §4c): a shared agent's memory (a team agent's, or a
    personal agent's shared with other people, TASK-1248) is shared with
    anyone who talks to it, so what it hears in a channel can come up
    anywhere it works. In the first person, like every line of the bot's
    own. Fixed text: it names nobody, so nothing from outside reaches it.
  */
  memoryNotice: 'Heads up: what I hear in this channel is shared with anyone who talks to me, and I may bring it up elsewhere.',

  // ── A bot request's DMs (TASK-1170; blocks.ts, bot-request-dms.ts) ──
  // The admin DM's notification and fallback: it names nobody.
  botRequestAsked: "Someone asked for an agent's own Slack bot.",
  /*
    The DM's subject, plain_text only (like hostSubject and skillSubject): the
    requester's display name, the bot's name and the agent's name are all from
    outside, so they are raw here and cleaned where the section is drawn. The
    agent is left out when it can't be named.
  */
  botRequestSubject: (i: { requester: string; botName: string; agentName: string | null }) =>
    i.agentName === null
      ? `${i.requester} wants to add @${i.botName} for an agent.`
      : `${i.requester} wants to add @${i.botName} (${i.agentName} agent).`,
  // The two button labels (plain_text).
  botRequestApprove: 'Approve',
  botRequestDecline: 'Decline',
  botRequestHow:
    'Approve opens Slack settings in the web app, where you add the bot with your own configuration token. ' +
    'Nothing secret goes through Slack.',
  botRequestApproved: (name: string) => `${shown(name)} approved this.`,
  botRequestDeclined: (name: string) => `${shown(name)} declined this.`,
  // Private: to a clicker who is not an admin, and to a click on a closed request.
  botRequestOnlyAdmin: 'Only an admin can answer this.',
  botRequestHandled: 'This request was already handled.',
  /*
    Who someone is when auth has no display name for them: the requester in
    the subject, and who approved or declined in the redraw. Never their
    email: Slack keeps a copy of what the bot says.
  */
  botRequestRequesterFallback: 'Someone',
  botRequestAdminFallback: 'An admin',
  /*
    To the agent's owner when someone else approved the bot: it is live and
    how to invite it. The bot is named by its @handle, through
    `shown(handle, '@')` after the line's own `@`, or by its name when it has
    none (the Allow kept no handle: bots.ts `keepHandle`).
  */
  botLiveForOwner: (bot: { botName: string; handle: string | null }) =>
    bot.handle === null
      ? `${shown(bot.botName)} is live. Invite it to a channel with /invite.`
      : `@${shown(bot.handle, '@')} is live. Invite it to a channel with /invite @${shown(bot.handle, '@')}.`,
  botDeclinedForOwner: (botName: string) =>
    `An admin declined your request for @${shown(botName, '@')}. ` +
    "You can ask again from the agent's Slack settings in the web app.",
} as const;
