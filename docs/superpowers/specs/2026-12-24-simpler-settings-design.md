# Simpler settings: design

Status: Vinay approved the structure on 2026-12-24 and picked the look on 2026-12-23. Nothing here is built yet.

**Changed on 2026-12-30:** "The look" and steps 2, 3 and 4 below are replaced by
`2026-12-30-new-look-and-layout-design.md`. Today and Tasks are one page now, called Tasks, so whatever this document sends
to Today goes there. That document also says what changes for steps 5 to 13.

The screens are clickable stories in `packages/channel-web/stories/simpler-settings`, on branch
`design/simpler-settings`: `pnpm exec storybook dev -p 6012` from `packages/channel-web`, group **Simpler settings**.
They are throwaway. The real pages are built from `@project-ax/ui`.

## Why

AX does a lot, and its settings show all of it. We read every screen and dialog and listed 1,469 items: pages, fields,
buttons, states and messages. The same subject often lives in several places. Model keys and choices are spread over
five. Tasks, Routines and Housekeeping are three views of one table.

| | Today | New |
|---|---|---|
| Settings pages | 32 | 16 |
| Settings on them | 152 | about 65 |
| Words on them | about 2,800 | about 670 |

What happened to the 1,469: 729 kept, 216 merged, 208 removed, 137 done automatically, 91 moved to where they are needed,
88 under Advanced. The story **0 Where everything went** has a row for each one.

## What people see

There is no Settings place any more. There are three places to look:

- **Your own things**, on the left rail: Today, Tasks, Skills, Chats. Your own menu has Admin (for admins), Appearance and
  Sign out.
- **An agent's page**, opened from its name. Its instructions are on the page itself. Below them: Connectors, Memory, Who
  can use it, Slack, Advanced.
- **Admin**, for the whole company: People, Connectors, Skills, AI models, Slack, Name and logo.

**The rule: outside Admin, what you change is yours. In Admin, it's for everyone.** An admin is also an ordinary user,
so company skills and other company settings never appear among their own.

| Agent pages (7) | Admin pages (9) |
|---|---|
| The agent | Admin |
| Connectors and websites | People: who can join, limits, groups |
| One connector | Connectors |
| Memory | One connector |
| Who can use it | Add a connector |
| Slack | Skills |
| Advanced | One skill |
| | AI models |
| | Slack |

Small edits open in a dialog on these pages.

### Clicks, before and after

| Job | Today | New |
|---|---|---|
| Set up a weekly job | about 7 | 1, and a sentence |
| Share an agent with one person | 8 | 6 |
| Add a company connector with a key | 8 | 6 |
| See who spent what, and change a limit | 7 | 5 |
| Sign in to a connector again | 5 | 4 |
| Add a connector, change instructions, stop a job, make an agent, put one in Slack | 5, 3, 3, 3, 4 | the same |

## Who may do what

These change permissions, so the server must enforce them. Hiding a button is not enough. Vinay said yes to all four.

| | Today | New |
|---|---|---|
| In a shared agent: allow a website for good, delete files, change memories | Anyone who uses it | Its owners. Others can allow a website just this once |
| Make someone an admin | Only by editing the database | Any admin, on that person's page |
| Who can join | A blank list lets in any Google account. The last way to sign in can be removed | Always names a company address. The last way to sign in can't be removed |
| Slack | An admin who stops halfway through adding someone's bot can't pick it up again; both people start over. Admins need a yes for their own agents too | An admin can finish an approval they started, and needs none for their own agent |

The first row replaces what the agent-sharing design (2026-11-25) allowed. Unchanged: only owners edit an agent, and being
an admin gives no rights over other people's agents.

## What AX does by itself

- Picks the small helper model that writes chat titles.
- Fills in model prices. Today every model that isn't Claude is charged as if it were Opus, unless an admin types prices.
- Works out a connector's sign-in and addresses from the web address you paste.
- Stops the daily `heartbeat` job. Its answer goes to a hidden chat, so it costs money and tells nobody.
- Keeps a Slack bot's name and picture the same as its agent's.
- Uses sensible time and size limits for agents. Only "More power for big jobs" is left as a choice.

## What goes away

Settings, Routines, Housekeeping, Teams, the helper model page, the price table, GitHub sign-in, the second connector
form, and the separate list of sites we read without asking.

## The look

Vinay's pick: an icon rail, white cards on grey, small type, squared buttons. Indigo means press. An orange diamond means
something is waiting on you. On a phone the rail becomes tabs at the bottom.

Most of it is new values for tokens that `@project-ax/ui` already has. The rest is changes to parts: the rail, the stack
of questions on Today, the agent's mark beside its name, a one-line message box, switches on the right, calmer notices,
and a card on setup pages. The stories fake these with a stylesheet, `look.css`. Don't copy it: use it to read off values.

## Order of work

Each step can be built, released and used without the later ones. An old page goes in the same step as the page that
replaces it, so nobody ever has two. Until its last page has moved, **Settings** stays in your own menu.

It all starts after the shared-skills work is on `main`, because both change the agent pages and Today.

| # | Step | Needs |
|---|---|---|
| 1 | Three fixes | nothing |
| 2 | The look | nothing |
| 3 | The rail, your menu, Chats | 2 |
| 4 | Today | 2 |
| 5 | One page for an agent | 2 |
| 6 | Connectors and websites | 5 |
| 7 | Admin home and People | 2 |
| 8 | Company connectors | 7; and 4 for requests on Today |
| 9 | AI models | 7 |
| 10 | Groups, then no more Teams | 5, 7 |
| 11 | Slack | 4, 5, 7, 10 |
| 12 | Tasks replaces Routines | 2 |
| 13 | First-time setup | 1, 7, 9 |

**1. Three fixes.** Bugs in today's app, worth shipping now. All three are on the board.
- Reloading during first-time setup can lock out the first admin. The same setup code should work again until setup is
  finished. (TASK-1393)
- The last way to sign in can be removed or turned off. The server should refuse, and count only ways the sign-in page
  really offers. (TASK-1334, already on the board)
- Sharing your own agent warns you that others will use your accounts. But once it is shared, signing in to a connector or
  adding a key says nothing. (TASK-1394)

**2. The look.** Token values and part changes in `packages/ui`, as `(ds)` tasks, in light and dark. Nothing moves. The
message box must put its **+** before the text in the page's real order; the stories only move it by eye, so the Tab key
visits it late.

**3. The rail, your menu, Chats.** Replaces the sidebar. The server needs a list of your chats across all agents.

**4. Today.** One question open at a time, at most three in sight, then "2 more". Every question gets the same short
buttons. What admins must answer (a connector someone asked for, a Slack bot) arrives here too.

**5. One page for an agent.** Merges the two sets of agent settings, and adds Memory, Who can use it and Advanced. The
owner-only rules land here. An agent that is limited to certain tools today must stay limited after its tick boxes
become switches. Housekeeping goes, with the `heartbeat` job.

**6. Connectors and websites.** One page for everything an agent can reach. A site is asked about once. Behind that stay
two separate permissions: letting us read a public page must never let the agent's programs connect to that site. Adds
switching account and replacing a key. One expired sign-in no longer fails the whole reply (`connector-union.ts`).

**7. Admin home and People.** Admin lists every company page from the start, and the ones we haven't rebuilt yet open as
they are today. One list of people with what they spent. Limits, storage, pausing, making an admin, and who can join all
open from it. Prices must fill themselves in before the price table goes.

**8. Company connectors.** One way to add: search, or paste an address. The person who asked for a connector is told the
answer. A company key can be typed where the form asks for it, which today's form can't do.

**9. AI models.** One page: the model agents use, the keys, and which others owners may choose. The helper model becomes
automatic. Removing a key says which agents stop.

**10. Groups, then no more Teams.** This is phases 2 and 3 of `docs/plans/2026-11-25-agent-sharing-design.md`. Groups don't
exist yet, so they come first, in People, and can be released alone. Then each team becomes a group, its agents are shared
with that group, and Teams goes. Team agents have special handling in storage, files, apps, routines, memory, Slack and
connector sign-in, so each needs checking. This is the riskiest step. Before it, list the team agents in production.

**11. Slack.** One page for the company, one for each agent. One token to paste instead of two: AX makes the second from
the first. If a shared agent goes back to "Just you", its bot leaves Slack.

**12. Tasks replaces Routines.** You say what should get done and when. Before Settings › Routines goes, Tasks must be able
to delete a job AX can no longer read, and let an agent's owners stop a colleague's.

**13. First-time setup.** Three steps: you, your AI keys, your team. It says what still doesn't work, such as memory
without its key.

After step 2, steps 3, 4, 5, 7 and 12 can be built at the same time. Whichever of 5, 6, 7 and 12 comes last also removes
Settings.

## Security

- Steps 1, 5, 6, 7, 8, 10, 11 and 13 change who can do what, or handle keys and sign-ins. Each runs the
  `security-checklist` skill.
- Making an admin is powerful. It asks for a confirm, works only for admins, and is recorded. An admin can't remove the
  last one.
- "Look something up without asking" relies on what the connector says about its own tools. New company connectors
  therefore show that choice to the admin who adds them.
- These stay in sight: which account is used, which address a connector talks to, who made it and whether that was
  checked, and that outsiders in Slack get answers with your access.
- Names from apps and connectors are other people's text. The page says so where someone must decide on one.
- A new or changed hook gets the boundary review from `CLAUDE.md`.

## How we'll know it works

1. Each step is walked in a real browser, on desktop and phone, in light and dark.
2. The ten jobs above take no more clicks than the table says.
3. For every row in **Where everything went** that a step touches, the function is still there or was removed on purpose.
4. Someone an agent is shared with is refused by the server when they try to keep a website, delete a file or change a
   memory.
5. After step 5, an agent limited to certain tools has exactly the same tools. After step 10, exactly the same people can
   use each team agent.
6. Someone who isn't technical does the ten jobs without help.

## What we checked on the stories

- All 76 stories, on desktop and phone, in light and dark: no page errors, and nothing wider than the screen.
- The 28 dialogs and menus we listed open, in both themes and on a phone.
- axe, an automatic accessibility checker, found no problems on the pages (desktop light and dark, phone light) or in the
  dialogs and menus (desktop, both themes). It did catch two faults we planted.
- Every text field on the pages has an outline of at least 3 to 1, except the message box.
- The Tab key was tried on three main pages: every stop shows a focus ring.
- Not checked: speed, screen readers, and real people. Stories can't tell us those.

## Calls I made

- The three fixes come first and don't wait for the design.
- The look ships before anything moves, so a problem with one is never confused with the other.
- At most three questions show on Today. More than that reads as a wall.
- The stories use $20 a person and $100 a company as sample limits. The real defaults stay at $5 and $100.
- Text fields have a darker outline than the look first had: at least 3 to 1 against what's around them, in light and dark,
  which is what accessibility guidelines ask for. It was 1.6 and 2. Vinay said yes on 2026-12-24, and the stories show it.
  The message box is the exception. It has no outline and stands out as a raised card with a send button.
