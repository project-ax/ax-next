# Skills belong to people and the company: design

Status: Vinay approved the screens and the rules (2026-12-23) and asked for my recommendations on the rest, with no
further stop before building. My own calls are listed at the end.

Skills come first. The simpler menus, helpers (subagents) and hosted apps each get their own design after this one.

## Why

Anthropic's advice is to run a few general agents that share skills, instead of many custom agents. AX pushes the
other way: a skill lives on one agent, so people make more agents just to hold know-how.

Vinay (2026-12-23): AX should be "very powerful and automated but hidden behind an extremely simple UI and mental
model".

The idea people need: **teach it once, and all your agents know it.** Something only one agent should do goes in that
agent's Instructions.

## What people see

The screens are the approved prototype: Storybook, "Simpler AX / 9 Lifted with orange tags", on branch
`design/simpler-ui`. The prototype is throwaway; the real pages are built from `@project-ax/ui`.

- **Teach.** You show an agent how you like something done, or press **Teach a skill**. A card shows the name and the
  steps: **Save as a skill · Edit · No**.
- **Use.** Just ask; the agent picks the skill. Or choose **+ › Use a skill**, as many as you like for one
  message: each shows as a tag you can take off again.
- **See which skills were used.** The grey line above a reply says so: "Used 2 skills, ran 3 commands". Open it: each skill has its own row where
  it was used, "Used Ticket triage, from Noor", and its name opens its page. More than three share one row, "Used 5 skills",
  that opens to the list. If skills were all the reply used, the line
  says "Used 2 skills" and opens straight to their names. It never mentions memories. While the agent works, it says what it's doing, such as
  "Using Friday client update…". A reply that did nothing has no line.
- **Under a reply.** A quiet row of small icons once it's finished: **Copy**, and a brain when it used memories. The brain
  opens the list, each memory with its **Fix**. This replaces today's "Used 2 memories" line.
- **Share.** A skill you own has **Share**. An admin sees it on Today, steps included, and says yes or no.
- **Skills page.** Yours first, then "From your team". Nothing to install, attach, switch on or browse.
- **Long lists.** Past eight skills, the Skills page and "Use a skill" get a search field, over names, descriptions and
  authors. Both are in A to Z order, yours first, and picking never moves a row.
- **One skill.** Its steps, **Use it**, **Share**, "Works with Mail". Edit, Stop sharing and Delete are in its menu.

One difference from the prototype: there, an agent's own offer ("Do it this way every time?") saved the skill without
showing the steps. Here the card always shows them. A saved skill steers every agent you have, so you should see it
first. It is still one tap.

## Rules

Approved 2026-12-23:

1. **A skill never adds a connector.** If the agent lacks one, it says so and offers to ask you.
2. **Nothing is saved without your yes.** Skills noticed in the background become suggestions on Today.
3. **Your private skills stay out of chats with outsiders.**
4. **A skill carries what it needs.** Deleting an agent doesn't delete skills.
5. **Same name: keep both, rename one.** If a skill and an agent's Instructions disagree, the Instructions win.
6. **Agents see every skill's name from the start, and read the full text only when they use one.**

## Goals, non-goals, anti-goals

**Goals**
- Teach one agent something, and a different agent can do it at your next message with no setup.
- One place for skills, and no new words to learn.
- Removing a connector from an agent sticks.

**Non-goals**
- Skills for a group of people. A skill is yours, or everyone's.
- Turning one company skill off for one person or one agent.
- Files other than text inside a skill (a Word template, an image).
- The new look and the new left rail. These pages use today's parts until that work lands.
- Offering to share the private skills a shared agent relies on.

**Anti-goals**
- Agents that nag. An offer appears at most once in a chat, and never interrupts work.
- Anyone's agent quietly losing something it can do today because we moved its skills.

## Approaches

**Who owns a skill**
1. Skills travel with the agent. Smallest change, but people must know which agent knows what.
2. **Skills belong to people and the company, and every agent has them. Picked by Vinay.**
3. One assistant with the agents hidden. Fewest concepts, but loses named agents, separate memories and sharing.

**How agents get them**
1. Load everything at the start. Simplest, but a chat can't start once the skills pass about 96 KB.
2. **Names at the start, full text when used. Picked by Vinay.**
3. The agent searches when it needs one. Handles thousands, but it can miss a skill it didn't think to look for.

## How it works

### Who has which skills

| Skill | Which agents have it | Who can change it |
|---|---|---|
| Yours | Any agent, whenever it is working for you | You |
| The company's | Every agent | The author and admins; admins can remove it |
| The company's, with no author (added by an admin) | Every agent | Admins |

"Working for you" is decided by who a turn runs as, which AX already knows:

| Turn | Skills |
|---|---|
| Your chat with any agent you can use, in AX or Slack | Yours and the company's |
| A task | Those of the person it runs as, and the company's |
| A turn asked for by someone without access to the agent (`isOutsiderTurn`) | The company's only |

So when Dana uses your shared agent, it has Dana's skills, not yours. What counts is who asked, not who can read the
reply: if you ask in a channel, your skills are used there, as your connectors already are.

A bot that answers outsiders with its owner's private skills today will stop doing that. Its owner can share those
skills. Before release we list the bots this affects.

An outsider could get an agent to repeat a company skill. The admin's share card therefore says: "Agents also use this
when someone without access to them asks, such as in Slack."

The existing `skills.allowUserInstalled` setting stays. When it is off, people can use skills but not teach them, and
**Teach a skill** isn't shown.

### Saving

Today an agent's save is held for a yes, but the card says only "Wants to install a skill it wrote for itself". The
yes covers a folder name, not the text, so nobody sees what they are agreeing to. That changes:

1. The agent drafts the skill. AX checks it before anyone is asked: format, size, the existing safety scan, a free
   name, and no mention of files that only this agent has. If a check fails, the agent is told why and can fix it.
   Nobody sees a card for a skill that can't be saved.
2. The card appears in the chat. Asking does not pause the agent.
3. **Save** stores exactly the text on the card, as yours. It works in every chat from the next message. Extra files are
   part of it: each can be opened and read before you answer. A draft with characters nobody can see is sent back.
4. **No** drops the draft.

If you don't answer:
- **You asked for the skill:** the card waits on Today with your other questions.
- **The agent offered:** it becomes a quiet line under "While you were away": "'Compare quotes' could be a skill". It
  doesn't count as something that needs you, and it goes away after 30 days.

**Changing a skill** works the same way: the card says "Change 'Meeting notes'?" and shows the new steps. An agent is
told to change an existing skill rather than add a near-copy, and it can see all the names. It can't change a
colleague's skill; it can offer to save your own version under another name.

**In Slack** the agent says the skill is ready and links to it in AX, because a channel is the wrong place to show a
private skill's steps. In a chat other people read, an agent offers a skill only when its person asks for one, and
keeps its name and steps out of the reply.

A turn with an outsider present can't save or offer a skill. That is already refused today and stays that way.

### Names

People see an ordinary name ("Friday client update", up to 60 characters). Today's format only allows a slug, so the
readable name is stored too, and the slug is made from it.

- A name must be free among your own skills. The agent picks another if it isn't.
- To share, the name must be free among the company's skills. If not: "There's already a 'Meeting notes', from Dana.
  Rename yours first."
- If you already have a private skill with the same name as a company one, you keep both. Yours keeps its name, and the
  company's shows as "Meeting notes (Dana)" to you and your agents.
- Slugs must avoid the runtime's own command names (`CLI_COMMAND_NAMES`), so no skill is unusable because of its name.

### Sharing

1. **Share** asks "Share with everyone? Every agent at {company} will know it, once an admin says yes."
2. Admins get a question on Today with the full steps. The first answer counts. An admin sharing their own skill
   doesn't wait, and as nobody else reads it, their dialog has all that goes out, as plain text.
3. On yes, that exact text goes live for everyone, with the author's name on it. On no, it stays private and the
   author is told.
4. **Editing a shared skill:** you get your new version straight away. Everyone else keeps the last approved version
   until an admin approves the change.
5. **Stop sharing** and **Delete** take effect at once, after a confirm that says everyone's agents will forget it.
   Admins can also stop sharing anyone's skill; the author keeps their own copy.

### Connectors

A skill can name the connectors it works with. That is information, not access.

- The step that adds a skill's connectors to a session (`resolveSkillReferencedConnectors`) goes away. An agent has
  the connectors on its own list, plus any older ones its owner's account still adds, which can already be removed.
  This fixes TASK-1391.
- When a skill needs one the agent lacks, the agent asks: "Let Juniper use Help desk?" **Add** does what the
  Connectors page does: adds it in one tap, or first asks for the sign-in or key it needs. A new tool,
  `request_connector`, replaces `request_capability` and `search_catalog`.
- In Slack, Allow and Deny appear only when nothing has to be typed or signed in to. Otherwise there is a link to AX.
- If you can't change that agent's connectors, there is no card. The agent says who can: "Dana can add Help desk to
  Fern."
- If the company has no such connector, the existing request to an admin (`connector_propose`) is used.

### Loading

What the code does today, read from source:

- Both runners already give the model names and descriptions only, and the full text on use. The limit is delivery: on
  Kubernetes every skill's full text must fit in one 96 KiB startup variable, or the sandbox won't start.
- The Claude runtime (2.1.119) gives the skill list 1% of the context window: 8,000 characters at 200,000 tokens. Past
  that it shortens the descriptions, then drops them. With full-length descriptions, that is about 30 skills. The
  limit can be raised.
- A sandbox also refuses to start with more than 50 skills. Each connector travels as a skill too, so it counts.

What has to be true:

1. Neither the size nor the number of anyone's skills stops a sandbox starting. Their text travels over the runner's
   own connection to AX. Connectors and AX's own two built-in skills keep using the startup variable.
2. Up to 100 skills are listed with their full descriptions, on both runners.
3. Past 100, descriptions get shorter but every name stays. Search comes when a company needs it.
4. A new, changed, shared or deleted skill takes effect in every open chat at its next message.
5. If a skill's text can't be fetched, the agent says so and carries on. The turn doesn't fail.
6. A runner can open only the skills on its own turn's list. AX checks this on every request; it doesn't trust the
   runner.
7. The agent is told that Instructions win over a skill.

### Suggestions

A background pass (`skill-reflection`) already looks for things you do repeatedly. It is off by default,
and its proposals wait behind the same blind card. It changes to:

- **Only suggest.** It can't save.
- **Run only for agents that nobody else uses.** A shared agent's memory includes what colleagues did, and their habits
  shouldn't become your skills.
- **At most three suggestions waiting.** "No" is remembered, and that one isn't suggested again.
- **On by default, once a week.** This is how people discover skills without being taught. The cost is a short
  background run for each unshared agent, which ends early when there is nothing new.

The per-agent switch moves to the agent's Advanced settings as "Suggest skills", and anyone who already turned it off
stays off. It now does what it says (TASK-613).

## What goes away

- Attaching skills to agents, by an admin or a person, and the "on by default" flag.
- Install, uninstall, drafts, "Awaiting review", promote and adopt.
- The catalog, searching it, and the requests filed when an agent couldn't find a skill. A missing connector still
  goes to an admin.
- Per-skill approvals of access. A skill has had no access of its own since TASK-100.
- The Skills sections in Settings and in agent settings.

There are no default skills for an agent either. Every agent has them all, and "Always use the Brand voice skill" in its
Instructions covers chats, tasks and Slack.

Admin › Skills stays as the place to add, edit and remove the company's skills, without the parts above.

## Moving what exists

This runs once, and a second start changes nothing. An agent keeps what it can do today, with the two exceptions
marked below.

1. **Connectors.** Whatever an agent reaches today because a skill names it is added to that agent's own connector
   list, unless it is marked as removed there. People can now see it and remove it for good. **Exception:** on an
   agent other people use, a connector that came from one person's own skills isn't added, because everyone using the
   agent would get it. The agent asks when it needs it.
2. **The catalog** becomes the company's skills, including ones that were attached to a single agent.
3. **People's own skills** stay theirs. **Exception:** they no longer load for outsiders (above).
4. **Skills agents wrote** and that are live today become skills of the person the agent was working for. They keep
   working, and that person can read, edit or delete them on the Skills page. Ones the safety scan stopped are left
   behind.
5. **Share requests waiting for an admin** carry over.
6. **An old "install a skill it wrote" question** still open saves nothing if someone says yes. It says to ask the
   agent for the skill again, and then the new card appears. These questions end by themselves within two days.
7. **Same name, same text:** kept once. **Same name, different text:** both kept, the second as
   "Meeting notes (Fern)", after the agent it came from.
8. Old tables stay in place, unread, following the additive-only migration rule.

Before this reaches production we list the catalog there, because skills made for one agent will reach all of them.

## Security

- **A skill's text is untrusted**, whoever wrote it. A web page could talk an agent into proposing a harmful one. The
  defences: the scan, a card showing the full text, a person's yes, and the fact that a skill grants no access.
- **Unattended and outsider turns can't save.** Unattended ones can suggest. Outsider ones can do neither.
- **A company skill steers other people's agents**, so an admin approves the exact text, and every later edit.
- **Private skills are kept out of outsider turns twice:** when the list is built, and when a skill is opened.
- Each PR here runs the `security-checklist` skill.

## Boundaries

- `@ax/skills` stays the only owner of skills. Two kinds of row: a person's, and the company's.
- New or changed hooks cover: the list for a turn, opening one skill, offering, answering an offer, sharing, and
  answering a share request. Payloads carry ids, names, text and files; no storage or transport words.
- Built-in skills (`ax-skill-creator`, `ax-connector-creator`) stay with the preset. They are never shown to people, and
  their text is rewritten for the new flow.
- Another implementation these hooks could have: skills kept in a company's own document store or repository.
- The list for a turn takes the person and whether an outsider asked. The skills plugin decides what that
  means, so callers can't get rule 3 wrong.

## Order of work

All of it is released together, because the parts depend on each other. It is built in this order, and an old screen goes
in the step that replaces what it shows.

1. **Ask for a connector by name.** The new tool and its card, on the web and in Slack.
2. **One set of skills.** Ownership, loading, the outsider rule, the end of the connector bridge, the move, and the
   Skills pages.
3. **Ask before saving.** The card with the steps, changing a skill, and suggestions.
4. **Sharing** through an admin's Today.
5. **Using one on purpose.** "Use a skill", the skills a reply used in its steps, and the icons under a reply.

This replaces or settles TASK-1391, TASK-834, TASK-893, TASK-1137, TASK-867, TASK-613, TASK-173 and TASK-1311. Each is
checked against the board before it is closed.

## How we'll know it works

Walked in a real browser, on both runners:

1. Teach Juniper something. Without any setup, Fern does it at the next message, in a chat that was already open.
2. Say No. It's gone, and nothing is listed.
3. A colleague uses your shared agent: they get their skills, not yours.
4. An outsider messages your Slack bot: your private skills are neither listed nor openable.
5. Remove a connector from an agent whose skill names it. It stays removed, and the agent asks when it needs it.
6. Share a skill, approve it as an admin, and use it as a third person. Edit it: the third person keeps the old text
   until the edit is approved.
7. Delete an agent. The skills it wrote are still there.
8. With 100 skills totalling more than 96 KiB, a chat starts, and the agent finds the right one by its description.
9. After the move, every agent reaches the connectors it reached before.
10. With "Always use the Brand voice skill" in its Instructions, an agent uses it in a new chat, a task and Slack, five
    times out of five in each.
11. A reply that used two skills, two memories and three commands says "Used 2 skills, ran 3 commands". Opened, each skill has a row
    that opens its page. The brain under the reply lists the memories, Fix works there, and Copy copies the reply.
    It reads the same after a reload.

## Calls I made

Vinay asked for my recommendations here instead of questions. Each is easy to change later unless it says otherwise.

- The save card always shows the steps. The prototype didn't, for an agent's own offer.
- Background suggestions are on for everyone, weekly, with at most three waiting.
- Company skills also load in chats with outsiders, as attached skills do today. The admin's card says so.
- The author of a shared skill gets their edit at once; everyone else waits for the admin.
- In a channel, what counts is who asked. Your own skills are used when you ask, even if others can read the reply.
- Connectors that agents reach only through a skill are added to those agents, rather than dropped. That includes any
  you tried to remove and couldn't; removing them will now stick.
- Everything ships in one release.
- Something only one agent should do goes in its Instructions. No skill is limited to one agent.
- Skills that agents already wrote move over without asking again.

## Left to the builder

Table layout and hook names; whether the runner fetches all the text at the start or one skill at a time, as long as
"Loading" holds; how open chats notice a change; how suggestions are stored; exact wording outside the quotes here.
