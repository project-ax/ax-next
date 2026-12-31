# The new look and layout: design

Status: Vinay picked the look on 2026-12-30 (Storybook, **Split/Airy**) and the order of work the same day. This document
waits for approval. Nothing here is built yet.

The screens are clickable stories in `packages/channel-web/stories/airy`, on branch `design/simpler-ax`:
`pnpm exec storybook dev -p 6016` from `packages/channel-web`. They are throwaway. The real pages are built from
`@project-ax/ui`, and new parts are added there first.

This replaces "The look" and steps 2, 3 and 4 of `2026-12-24-simpler-settings-design.md`. The rest of that document
stands, with the changes listed under **After step 4**.

## Why

Vinay liked the 12-23 look but found it "a little too cutesy": rounded white cards floating on grey. Then, looking at
alternatives: too many lines, too much text, and Today and Tasks overlapped.

**Goals**

- Calm and airy. Lists are titles and space. Few lines, no floating cards, small type.
- It looks at home beside Claude and ChatGPT, and beside Linear and Stripe.
- Going from one task, chat or skill to the next is one click, and the list never disappears.
- Everything people can do today, they can still do. What we remove on purpose is listed under **Calls I made**.

**Not goals**

- New features. The one exception is choosing an agent inside a new chat, because the sidebar that did it goes away.
- Rebuilding settings, agent pages or Admin. They get the new look in step 1 and their new layout in the settings plan.
- Hosted apps built in `canopy-apps`. They have their own copy of the parts.

**It would be a failure if** it became two looks at once, if a list hid that something was wrong, or if a yes became
easier to give by accident.

## Approaches

| | Good | Bad |
|---|---|---|
| **1. Look first, then one place at a time. Picked by Vinay.** | Small releases, one style at any time, fits the order already approved, least in the way of other sessions | People see several changes. Step 1 puts the new look on the old layout for a while |
| 2. Behind a switch, then change over once | One big change, early use | Two versions to look after, and a switch to build first |
| 3. One place at a time, look and layout together | Each place done in one go | The app is half green, half indigo until the end |

## The look

Read exact values off `airy/airy.css`, then `page/page.css`, `split/split.css` and `looks/base.css`, which it builds on.
Don't copy the stylesheets: they become token values and part changes in `packages/ui`.

**Colour.** Bare HSL, as in `foundation/tokens.ts`.

| Used for | Light | Dark |
|---|---|---|
| The page | `0 0% 100%` | `165 12% 8%` |
| Rail and list | `150 16% 97.6%` | `165 14% 6.3%` |
| Menus and dialogs | `0 0% 100%` | `160 9% 16%` |
| Quoted text, such as an email to send | `155 16% 96.5%` | `160 10% 11.5%` |
| Text | `165 22% 10%` | `150 10% 90%` |
| Quieter text | `165 7% 38%` | `155 6% 62%` |
| Main button and count | `164 62% 21%` | `158 42% 68%` |
| Main button, pointed at | `164 66% 16%` | `158 48% 76%` |
| Text on the main button | `0 0% 100%` | `165 40% 8%` |
| Link | `164 62% 23%` | `158 46% 70%` |
| Something is wrong (changed 12-31, Vinay's pick) | `354 70% 43%` | `354 88% 74%` |
| Row, pointed at | `155 14% 94.5%` | `160 9% 12%` |
| Row, open | `155 18% 91.5%` | `160 12% 15.5%` |
| Focus ring | `164 55% 34%` | `158 45% 58%` |
| Outline of a text field | `160 8% 54%` | `160 8% 40%` |

- Dark green means press this. Red words mean something is wrong. Nothing else has a colour of its own
  (changed 12-31, Vinay's pick).
- We measured the text colours on every background in the table: at least 4.5 to 1, light and dark. The text field outline
  is **darker than in the stories**, which had 1.65 to 1. Vinay asked for at least 3 to 1 on 2026-12-24. The message box
  is the exception, as before: it keeps the faint outline.
- Success and warning colours aren't in the stories. Keep today's success colour if it still passes on the new backgrounds.
  The warning colour is amber (changed 12-31, Vinay's pick).

**Type.** Libre Franklin instead of Inter, one variable file served by us. Wide windows: 13px text on 18 to 20px lines,
18px page titles, 15px list titles, 12px for times and labels. Phones: 14px text, 16px in anything you type into, or
iPhones zoom in. Characters the font lacks fall back to the system font. Check the licence and add it to
`THIRD-PARTY-NOTICES.md`. Charts and cards an agent draws in chat carry their own copy of Inter (`visual/visual-assets.ts`):
they change font and colours in the same step.

**Shape.** Panels are flat and touch each other. The faint tone of the rail and list, not a line, separates them from the
page. Corners: 6px on rows and buttons, 8 to 10px on message bubbles and menus. Only menus and dialogs have a shadow. No
lines between rows, under headings or in tables. An outline means you can type there.

**Rows.** 34px high in a list, 48px on a phone. The highlight starts at least 12px before the text and ends 12px after it.
A row that opens something opens wherever you click it. **Don't stretch an invisible button over a table row:** in Safari
the last row then catches every click on the page.

**Movement.** On wide windows nothing slides: what you open simply changes. On a phone what you open slides in from the
right and follows your finger back. Buttons react to the press, not to the release. For people who ask for less motion,
slides become short fades.

## The layout

**Wide windows (768px and up): rail, list, what's open.**

```
┌────┬──────────────────────┬───────────────────────────────────────┐
│ AX │ Tasks           +New │  Wants to use Gmail · Send email   …  │
│ ▣2 │ All Juniper Fern     │  Juniper, for Launch the booking page │
│ ◯  │ Needs you            │                                       │
│ ✦  │  Gmail · Send email  │  To       ana@example.com             │
│    │  Late invoices       │  Subject  Booking is open             │
│    │ Running              │  Body     Hi Ana, you can now book…   │
│    │  Tidy the inbox      │  Written by the agent.                │
│    │ Done ›               │  [Yes, go ahead]  No, I'll handle it  │
│ S  │                      │  Message Juniper about this…          │
└────┴──────────────────────┴───────────────────────────────────────┘
```

- The rail is 52px of icons, always. Names show on hover and keyboard focus. Top: Tasks, Chats, Skills. Bottom: you.
  Tasks carries the count of what needs you. The choice between a wide and a narrow sidebar goes away.
- The list is 232 to 288px wide and **never leaves**. It scrolls by itself, and its title, agent switch and **New** stay put.
- What's open sits in a 600px column in the middle of the rest. This replaces the 900px rule of 2026-12-23 on every page
  that has moved to this layout. Pages that haven't keep 900px until they do.
- Up and Down move through the list and open as they go.
- Picking something never changes the order of the list.
- Leaving a form with unsaved edits still asks first (`leave-guard`). A list that's always there makes leaving easier.

**Phones: the list, then what you picked over it.** Tabs at the bottom: Tasks, Chats, Skills, You. **The tabs always stay,
also when something is open.** Back, or a swipe, returns to the list where you left it. The browser's Back does the same.

**Titles only.** A row has a title, and one short thing at the end: a time, or a word if something is wrong. No icons, no
second line, on phones too. The agent's name is still read out by a screen reader. The phone stories still show the agent's
initial and sometimes a second line: leave both out. The bold titles in the stories mean "something new". The app doesn't
keep track of what you've seen, so they aren't built.

**The agent switch**, at the top of Tasks and Chats: **All**, then as many whole names as fit, then **More** if some don't.
More opens a searchable list of all agents, and for Tasks says how many things of theirs need you. A name you pick there
takes the last place in the row. Tasks and Chats each remember their own choice. If you open something the filter would
hide, that filter goes back to All. With one agent there is no switch.

## Order of work

Each step is its own pull request and can be released alone. Steps 1 to 3 can also wait for each other and go out
together: Vinay decides that at each deploy.

| # | Step | Needs |
|---|---|---|
| 1 | The look, everywhere | nothing |
| 2 | Rail, phone tabs, Chats | 1, and see **Working next to the memory session** |
| 3 | Tasks, with Today in it | 2 |
| 4 | Skills | 2 |

**A step starts with stories.** Some screens below aren't drawn yet. Each step draws its own first, in Storybook, and Vinay
looks at them before the real pages are built.

### Step 1. The look, everywhere

Token values and part changes in `packages/ui`, as `(ds)` tasks. **Nothing moves and no page changes its code**, apart from
the font file and the agent-drawn charts.

- The values above. Flat panels in `AppShell` and `Sidebar`: no gap, corners or shadow. No dividers in `List` and
  `DataTable`.
- Chat: you on the right in a soft bubble, the agent on the left with no picture, name or box.
- One message box in one line that grows as you type, with **+** before the text in the real order, so Tab reaches it first.
- The square with an agent's initials turns grey, in the one shared part (`Avatar`). It disappears from a page only when that
  page gets its new layout.
- `DESIGN.md`, the `ax-ui` skill's references and the token tests say the new values.
- *To draw first:* today's Tasks, a chat, Agent settings and an Admin page in the new look on the old layout.

Nearly all of the 1,700 or so stored screenshots change. Look at them in sheets, a group at a time. A picture that
changed in some way other than colour, type, lines, corners or spacing is a bug until explained.

### Step 2. Rail, phone tabs, Chats

**The frame.** New in `packages/ui`: a rail that becomes bottom tabs on a phone, a page with a list beside what's open, a
list row that is only a title, and the switch with More. Pages use them; none styles anything. Until step 3 the rail has
Today, Tasks, Chats and Skills.

**Chats** lists every chat you have, with all agents, newest first, under Today, Yesterday, Last week and Earlier.

- The server gets one new route for it. `conversations:list` already returns a person's chats across agents when no agent
  is named, so no hook changes. That call doesn't check the agents, so **the route leaves out chats whose agent you can no
  longer use**. It sends id, agent, title, time and whether a reply is under way, and nothing else. The
  older `GET /api/chat/conversations` has the same gap: give it the same check, or remove it if nothing calls it.
- A chat with a reply under way says **Working** where its time would be. That replaces Today's "Working" view. The
  marker the list returns (`activeReqId`) isn't enough: it stays set after a refused message, such as a usage limit. For the
  few chats that have it, use the same rule as an open chat (`replyInFlight` in `routes-workspace.ts`).
- Every chat gets its own address, `/workspace/agents/<agent>/chats/<chat>`, so it survives a reload and can be
  bookmarked. `/workspace/chats` opens the newest one on wide windows and the list on a phone. `/workspace/agents/<agent>`
  still opens that agent's newest chat, and every other address keeps working.
- **New** starts a chat with the agent the list is filtered to, otherwise the one you used last. **Its name at the top is
  a menu** with all agents, search, and **New agent…** at the end. After the first message the agent can't change. Nothing
  is saved until you send something.
- The name of the agent at the top of a chat opens that agent's settings, as they are today. Someone the agent is only
  shared with can't open those. For them the name opens its Memory page once that exists, and until then it's plain text.
- The chat's **…** menu has Rename, Export as text and Delete, which sit on the sidebar's rows today.
- Search is an icon beside New. It looks through titles, as today.
- The side panel (memory, activity, files, artifacts) stays as it is. It sits beside the chat only while the chat keeps at
  least 420px. Otherwise it opens over the chat, as it does on small windows now.

**You**, at the bottom of the rail: Settings, Appearance, Sign out. "Settings" stays until its last page has moved. Settings
keeps its own sidebar for now, so on a phone the tabs are missing there until the settings plan reaches it.

**What the sidebar did, and where it went:** switching agent → the switch; agent settings → the agent's name; new agent →
the menu in a new chat; delete an agent → the **…** menu on its settings page.

*To draw first:* a new chat with its agent menu, the chat's **…** menu, search, the side panel at 1024, 1280 and 1440px, and
the loading, failed and empty states of the list.

### Step 3. Tasks, with Today in it

`/workspace` opens Tasks. The rules for what waits on you don't change: `waitingOnYou` and `todayQueue` stay the one place
that decides it, and the count on the rail is that number.

| Group | What's in it |
|---|---|
| **Needs you** | In today's order: agents that stopped to ask for access, tasks with a question, other approvals, skills you asked for, and for admins what others ask to share |
| **Running** | Every running task, repeat jobs too. What's wrong comes first, with a word: "Off track", "No recent update". Then by when it runs next, which the list's route must start sending |
| **While you were away** | Ideas from agents, a no to something you asked to share, and what agents changed about themselves. Never counted |
| **Paused**, **Done** | Closed until you open them |

A group with nothing in it isn't drawn. A task being worked on right now says **Working** where its time would be. Repeat jobs
already send that. The list's route adds it for the other kinds. If that turns out to need a hook change, they go without
it and the pull request says so.

**Reading must never look like "nothing".** Today refuses to say "nothing is waiting" when it couldn't check, and that
stays. Until every read has answered, the list says it's still checking. If one failed, a notice at the top of the list
says which and offers **Try again** or **Sign in again**. Only when all of them answered may it say "Nothing needs you."

**Opening Tasks** shows the first thing that needs you. If nothing does, it shows New task. On a phone it shows the list.

**A question** is the title, who asks and for which task, what would be sent, and the answers. Everything `DecisionRow` and
`GrantRow` handle stays: what changed since it was asked, a yes that waits for the agent's next try, and an action still in
its grace period.

**What an approval is called, and what it shows** (Vinay, 2026-12-30: our own titles, readable content). The stories show
more than the app can do here. Their short titles ("Refund, $240") and their Edit button aren't built.

- **Titles stay ours.** In the list: the task's name if it was asked during a task, otherwise the app and the action, "Gmail ·
  Send email", otherwise today's sentence. The agent never writes a title, because an agent tricked by a bad email could put
  a harmless title on a harmful action. The list's route sends the "app · action" name, made by the same function as the
  activity panel's (`connectorToolLabel`). Never cut it out of the sentence. If two rows would read the same, each ends with
  its agent's name.
- **What would be sent is shown as fields and text, not code**: To, Subject, Body. The server makes the fields from the held
  call, as it does today for a proposed task (`wireTask`), with the same cleaning and limits. The screen says they're written
  by the agent.
- **Nothing may be left out.** A field we have no nice name for is shown under its own name. Nested values are shown too. If
  something is too long, the page says it's only the beginning, and the server treats that yes as it does today
  (`requestShownInFull`): that check must look at what this page really shows. The exact request stays, closed, under "What it
  wants to run".
- The approval card in a chat shows the same fields, from the same part.
- Today's second button, "Show me the details", only opens the agent. It becomes a link to the agent's chat.

- A task with several questions is one row, "3 questions". Opening it shows them one below the other.
- After an answer the next question opens in the same place. A short message says what happened, with **Undo** where the
  server can still take it back. Where it can't, there is no Undo. Focus goes to the next question's title.
- If an answer fails, the question stays open and says so.
- **Answering from the list.** A row can have one quick button, shown when you point at it or reach it with the keyboard,
  and always on a phone. Only for a yes that sends, spends and deletes nothing, and only when the row's title already says
  everything you agree to. Today that is one thing: letting an agent open a named website, **just this once**. Allowing it
  for good takes opening the question. **Never** for approving an action, for a connector, for a skill (you must see its
  files first), or for anything an admin answers for others.

**A task** is one column: its question if it has one, how it's going, what's still to do, then two closed parts, "What it has
done" and "About this task", and a message box to its agent. The **…** menu has check now, pause, edit, duplicate and
delete. Every function of today's task page stays: steps, finish date, notes, app updates, check-ins, mark done and
reopen.

**New task** asks one thing: "What should get done?" You say it in your own words, with when, and pick the agent. **Start**
opens a new chat with that agent and sends "Set up a task:" followed by your words, so you see what was sent. The agent asks
if something is missing. Then it shows a card with what it will do and when, **and nothing starts until you say yes** (Vinay,
2026-12-30). After that the task is in the list.

- That card and that yes exist today. The permission rules don't change: an agent always asks before it starts a task. For a
  repeat job it asks unless you chose Always Allow for that agent.
- If you leave the chat before answering, the question waits under Needs you, as today.
- The card's button says "Allow once" today, which reads wrong for something that keeps running. For starting a task it says
  **Allow**.
- A link, "Fill in the details yourself", opens today's form.

*To draw first:* an approval with short and with very long content, an access request, a skill to look at, a request to share, what agents changed about themselves, a task
with everything on it, and the checking, failed and signed-out states.

### Step 4. Skills

The list has **Yours** and **From your team**, with search past eight skills, as now. One skill opens beside it: its steps,
what it works with, **Use it** and **Share**, and the rest in the **…** menu. **Use it** opens a new chat with the skill
picked, as today. **Teach a skill** is the list's button. Links from Slack to an offered skill keep working and open it in
Tasks. *To draw first:* editing a skill, its files, and an empty first day.

### After step 4

The settings plan goes on from its step 5, with these changes:

- Its look, its Today page and its steps 2, 3 and 4 are done here. What it sends to Today goes to Tasks.
- Agent pages and Admin use this layout: their sections are the list, and the section you pick is what's open. The stories
  "Agent", "Agent connector", "Admin people" and "Admin shared skills" show it.
- Its step 12, Tasks replaces Routines, keeps the part about Settings › Routines. Its simple way to start a task is here.

## Working next to the memory session

It is building the Memory pages on `feat/memory-pages`. Agreed with it on 2026-12-30:

- Everything meets on `main`. Nobody merges the other's branch.
- Step 1 waits for nobody. The Memory page uses the shared parts, so it gets the new look by itself. Its change to `List`
  (a pressable row can show its whole title) must survive: `list.test.tsx` stays green.
- **Step 2 and its task 14, the Memory page, are never built at the same time.** Both change `WorkspaceShell.tsx`,
  `workspace-route.ts` and `AgentView.tsx`. Whichever is ready first goes into `main`, and the other starts from there. If
  step 2 is ready while their page still waits to merge, step 2 goes first, unless they are days away.
- Whoever merges second retakes the screenshots and never merges pictures by hand.
- Keep, when rewriting `AgentView`: someone an agent is only shared with can open its Memory page, a topic is a further part
  of the address after `settings/memory`, and the memory panel's content is theirs to change.

## Security

- Step 2 adds a route that lists chats, and step 3 changes how approvals are given. Both run the `security-checklist` skill.
- Titles, names, updates and questions come from agents and other people. They stay plain text, never markup.
- No permission changes. The server decides who may answer, and what an agent has to ask for, as today.
- Showing a held call as fields must not hide part of it. Someone who says yes has seen everything, or has been told they
  haven't.
- No hook changes are planned. If one turns out to be needed, it gets the boundary review from `CLAUDE.md`.

## How we'll know it works

1. Each step is walked in a real browser on wide, tablet and phone sizes, in light and dark, and **the clicks run in Chromium
   and in WebKit**, Safari's engine. We shipped ourselves a dead highlight in Safari because only Chromium was tried. Add a
   small WebKit run to CI for rows, menus and the phone's tabs.
2. One real iPhone before step 2 is released. Swiping back and the keyboard can't be judged on a simulated one.
3. Before steps 2, 3 and 4, list every control and message on the screens being replaced. Each one is still there
   afterwards, or named under **Calls I made**.
4. From Tasks with nothing to scroll, any task, chat or skill in the list is one click away, and going to the next is one more.
5. With any read failing, no screen says that nothing needs you.
6. Tests cover: a chat with an agent you lost isn't listed; no quick button on an approval, a skill or an admin's question;
   every field of a held call is on the page, or the page says it's cut; no text from an agent ends up in an approval's title;
   old addresses still open the right thing; the phone tabs are there on every page except Settings.
7. axe finds nothing, in light and dark. Every pair of colours in use passes the contrast test, and text fields reach 3 to 1.
8. Nothing is wider than the screen from 320px up.

## Left to the builder

Names and props of the new parts, whether the rail is a new part or a mode of `Sidebar`, how the live chat and the list share
one state, when to load more than the first hundred chats, how arrow keys avoid loading every chat they pass, and how the
code is split. `WorkspaceShell.tsx` and `AgentView.tsx` are large: move out what a step touches, and leave the rest.

## Calls I made

- **Today's message box goes away**, and with it "Auto", which suggests an agent for what you typed. You start in Chats or
  New task and pick the agent yourself. The route behind Auto goes too.
- Today's line with the date and "Three things are waiting on you" goes. The count and the group say it.
- No Edit button on an approval. Today you can say yes or no; changing what gets sent would be a new feature.
- Fewer quick buttons than in the stories: only for opening a named website once. The stories also have them on a skill and
  on signing in.
- Text fields have a darker outline than in the stories.
- Phone rows are titles only, like the wide list. The stories still have initials and second lines there.
- No bold for new things. That needs the app to remember what you've seen, which would be a new feature.
- "Working" is a word on a chat or a task, not a page.
- The memory panel and the other side panels keep their place and their buttons.
- An agent's initials turn grey everywhere in step 1, and disappear from each page as it gets its new layout.
- New task offers the agents whose tasks you may manage, as today's form does. An agent only shared with you isn't one.
