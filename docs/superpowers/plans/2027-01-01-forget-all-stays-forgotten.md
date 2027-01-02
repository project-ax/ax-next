# "Forget all of X" Stays Forgotten: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After "Forget all of X" on the Memory page, the agent notes nothing new that names X, until it asked and the person said yes, or until an Undo.

**Architecture:** Each press leaves one stored record: the ids it forgot, and the thing's names as keyed hashes, made with the key that the notes of erased memories already have. The pass after a chat, `memory_note` and `memory_fix` ask these records before they write. An Undo, right away or later under "Recently forgotten", and a yes to the agent's question delete them. All of it is inside `@ax/memory`; the page only gets another sentence.

**Tech Stack:** TypeScript, the hook bus, HMAC from `node:crypto`, vitest, React with `@project-ax/ui`.

**Spec:** `.superpowers/sdd/2027-01-01-forget-all-stays-forgotten/design.md` (in this worktree, not in git). It ends with two questions for the project's owner. Both were answered with yes on 2027-01-01: the rule goes by the name on the button, and it is the same for people.

**Tried before:** Tasks 1 to 5 were written once in a throwaway copy. The files are in `.superpowers/sdd/2027-01-01-forget-all-stays-forgotten/measure/prototype/`, called "the prototype" below: `held-names.ts`, `holds.ts`, `held-names.test.ts`, `holds.test.ts`, `forget-all.test.ts`, `memory.diff` (the other source files of the package) and `channel-web.diff`. They type-check there, and all 4,943 tests of `@ax/memory` and the 434 of the Memory page pass. Not tried: the canary, the Postgres store, lint, the story, a browser.

**First:** `pnpm install --frozen-lockfile && pnpm build`. The worktree has no `node_modules` yet.

## Global Constraints

- "A forgotten memory comes back only on purpose."
- No model judges anything, and the extraction prompt isn't touched. The rule compares the words of names and nothing else.
- The rule goes in exactly as it is in the prototype. The design's numbers are for that one. A change to it means measuring again.
- No name, no hash and no memory text in a log line, an error message or a tool's answer.
- What can't be checked isn't saved, unless the person said yes to it. What a person types on the Memory page is always saved.
- No hook changes its input or output. No import between plugins. No new package. No setting and no list.
- `WorkspaceShell.tsx`, `workspace-route.ts`, `AgentView.tsx` and the sidebar are being changed elsewhere. Nothing here needs them.
- Made-up names only: the repo is public.
- All six tasks are one pull request. A stored name that nothing reads would be half-wired.

## Review Focus

1. X is an ordinary word or a place ("Bloom", "Cello", "IT", "Green Valley Farms"): what the person says about other things goes on being learned. (Task 1)
2. The server's key is lost, or storage fails: nothing is half done. The button forgets nothing, an Undo brings nothing back and works the next time, and no second key is made. (Tasks 2 and 3)
3. The button is pressed while a pass is reading the chat: that pass saves nothing of it. (Task 3)
4. The person types a memory about X themselves, presses again, and takes only one press back: what they typed is saved, and the other press still counts. (Task 3)
5. A note names two things that were both forgotten: a yes to one doesn't free the other. (Task 4)

---

### Task 1: What a thing is called, and whether a memory says it [tier: sensitive]

Reads text that models wrote, so it needs `security-checklist`.

**Files:**
- Create: `packages/memory/src/held-names.ts`
- Modify: `packages/memory/src/twins.ts:281` (one more kind for `Hide`: `'name'`)
- Test: `packages/memory/src/__tests__/held-names.test.ts`

**Interfaces:**
- Consumes: `TwinCandidate`, `Hide` (`twins.ts`), `nameWords`, `isPersonSubject` (`audience.ts`), `isCalledBy`, `SMALL_WORDS` (`pages-names.ts`), `isAgentSubject` (`self-report.ts`).
- Produces:

```ts
/** A thing on the page. `gone`: its memories. `stays`: every other one in use. `headings`: the names of the other things. */
export interface NamedThing { name: string; gone: readonly TwinCandidate[]; stays: readonly TwinCandidate[]; headings: readonly string[] }
/** `needsCapital`: a single word, which could be one like any other. In a value it counts only as a name is written. */
export interface HeldName { words: string[]; needsCapital: boolean }
/** The names as they are kept. `most`: how many words the longest one has. */
export interface HiddenNames { capital: string[]; any: string[]; most: number }
export function namesOf(thing: NamedThing): HeldName[];
export function hideNames(names: readonly HeldName[], hide: Hide): HiddenNames;
export function saysOneOf(memory: TwinCandidate, names: HiddenNames, hide: Hide): boolean;
```

**The rule, in words** (the code is the prototype's):
- A text is cut into words as the page's own name check does it, in order, less accents and a final "s". "IT" and "US" in capitals are not "it" and "us".
- The names of a thing: its whole name; each label of its own memories that is made only of words of that name (`harrow` for "Harrow deal"); and the short form, which is the first word, not counting a title ("St", "Dr", "Project").
- There is a short form only when every word of the name is written like one, or when a label of its memories has the short form without the word after it (`porto_travel` for "Porto offsite"). Never for a code ("ORB-1184") or an owner ("Theo's sync script").
- A short form or a label is left out when another heading has it. A single word is left out as well when it is a month, a day or a word that begins many names ("New", "San"), or when memory writes it small somewhere ("green tea").
- A memory says a name when its words stand one after the other in the label, the relation or the value, also run together or cut in two ("harrowgatefoods.example", "Harrow Gate Foods"). A single word in a value has to have a capital, unless the thing's own memories write it small. The label of the person or the agent never counts.

**Cases the test pins** (all 48 are in the prototype's test file):

| Thing | Its memories | Called |
|---|---|---|
| Harrowgate Foods | `harrowgate_foods`, "Contact at Harrowgate Foods" | `harrowgate food`; `harrowgate` with a capital |
| St Orrin's | `st_orrins_hospice` | `st orrin`; `orrin` with a capital |
| Porto offsite | `porto_travel` | `porto offsite`; `porto` with a capital |
| Cello | "cello in the evenings" | `cello`, in any case |
| Green Valley Farms, with "green tea" in memory; May Partners; New Leaf; Mid-Harle; Three-year plan | | only the whole name |
| The; —; (empty) | | nothing |

After "Harrowgate Foods": `has_call_with: Harrowgate on Thursday`, `stated_harrowgate_foods_renewal: March 14` and "Hárrowgate Foods" are held. "Harrow Road", "foods for the office", `ines_calloway: ill since May`, `hgf: invoices split by depot` and "Harowgate Foods" are not; the last three are limits. After "Bloom": "flowers from Bloom" is held, "roses, in full bloom" is not. After "IT": "the laptop from IT" is held, "it by Friday" is not.

- [ ] **Step 1:** Put the prototype's `held-names.test.ts` in place. Read it against the table above.
- [ ] **Step 2:** Run `pnpm --filter @ax/memory test held-names`. Expected: FAIL, no module `../held-names.js`.
- [ ] **Step 3:** Put the prototype's `held-names.ts` in place, unchanged, and add `'name'` to `Hide`.
- [ ] **Step 4:** Run the same command. Expected: 48 pass. `pnpm --filter @ax/memory build`: clean.
- [ ] **Step 5:** Commit: `feat(memory): the names a forgotten thing goes by`

### Task 2: What a press leaves, and how it goes again [tier: sensitive]

Secrets and stored state, so it needs `security-checklist`.

**Files:**
- Create: `packages/memory/src/holds.ts`
- Modify: `packages/memory/src/forgotten-notes.ts`, `packages/memory/src/erase.ts` (its private `keyForNotes`, lines 129 to 138, moves)
- Test: `packages/memory/src/__tests__/holds.test.ts`

**Interfaces:**
- Consumes: Task 1; `hideFor`, `canKeepNotes`, `UNREADABLE_NOTE_EVENT` (`forgotten-notes.ts`).
- Produces, in `holds.ts`:

```ts
export const LIFT_FAILED_EVENT = 'memory_held_lift_failed';
/** Call it BEFORE the memories `ids` are forgotten: when it throws, nothing may be forgotten. Answers how to take it back, which never rejects, or `undefined` when nothing is held. */
export function hold(bus: HookBus, ctx: AgentContext, ids: readonly string[], names: readonly HeldName[]): Promise<(() => Promise<void>) | undefined>;
/** One of these memories comes back on purpose, and so does what it was forgotten with. Needs no key. Throws when it can't. */
export function liftForRows(bus: HookBus, ctx: AgentContext, ids: ReadonlySet<string>): Promise<void>;
/** `over`: what is held and named in this memory. Empty: it may be noted. */
export interface Holds { over(memory: TwinCandidate): string[] }
/** `undefined`: nothing is held. Throws when nobody can tell. */
export function readHolds(bus: HookBus, ctx: AgentContext): Promise<Holds | undefined>;
/** After a yes to `question`: lifts what it names, but not what `old` names, the memory that it corrects. Never rejects. */
export function liftAsked(bus: HookBus, ctx: AgentContext, question: TwinCandidate, old?: TwinCandidate): Promise<void>;
```

- Produces, in `forgotten-notes.ts`: `heldPrefix(agentId)`, `NO_KEY_MESSAGE`, `keyForNotes(bus, ctx): Promise<Hide>` (from `erase.ts`), `storedUnder(bus, ctx, prefix)` (was `storedNotes`), and the exports `strings` and `unreadableKey`.

**Decided:**
- One document per press: key `memory:held:<URL-encoded agent id>:<uuid>`, value `{ v: 1, ids, capital, any, most }`. No name in it, and no time.
- `keyForNotes` makes a key only when nothing is left under `memory:forgotten:` **and** nothing under `memory:held:`.
- `deleteNotes` removes both, then the key. So deleting an agent needs no new stage.
- No names, or a host that can't keep notes: `hold` stores nothing and answers a no-op.
- One that can't be parsed is left out and counted in the existing `memory_forgotten_note_unreadable`.
- `over` hides each piece of a text once, however many names are held. Without that, 200 names and a text of 8,192 characters take 4.5 s instead of 0.5 s.
- A failed lift logs `LIFT_FAILED_EVENT` with `{ agentId, ...faultLogFields(error) }`.

**Tests** (in the prototype's file, over `registerNoteStorage`):
- `holds what names the thing, for this agent, and keeps no readable name`: the stored value equals `{ v: 1, ids: ['m1', 'm2'], capital: [one], any: [one], most: 2 }` and doesn't match `/harrowgate|food/i`; another agent's `readHolds` is `undefined`.
- `a name that says nothing leaves nothing, and neither does a host without storage`
- `goes by its own answer, or with any of its memories, and no other goes along`
- `a yes frees what was asked about and is named again, and nothing that only the new one names`
- `no second key is made while something is left that was made with the first`: both `hold` and `readHolds` reject with "no key for them"; `liftForRows` still works.
- `nobody can tell when it cannot be read: it throws`
- `one that is not ours to read is left out, and said` (four shapes)
- `a lift that fails leaves it held and logs no words`
- `goes with the agent, and not with one whose id only looks like it` (a store that ignores case; `agent-10` beside `agent-1`)
- `a long text and many names: each word is hidden once`: under 2.5 s.

- [ ] **Step 1:** Put the test file in place. Run `pnpm --filter @ax/memory test holds`. Expected: FAIL, no module `../holds.js`.
- [ ] **Step 2:** Write `holds.ts`, and change `forgotten-notes.ts` and `erase.ts`. Correct the comment on `hideFor`: it says that only the sweep creates a key.
- [ ] **Step 3:** Run `pnpm --filter @ax/memory test holds forgotten-notes erase`. Expected: all pass, the existing ones unchanged.
- [ ] **Step 4:** Commit: `feat(memory): keep the names of what was forgotten as a whole, as hashes`

### Task 3: The button, its Undo, and the learning after a chat [tier: sensitive]

This is the fix for finding D. Its first test is the one that would have caught it. Needs `security-checklist`.

**Files:**
- Modify: `packages/memory/src/pages-hooks.ts:235-257`, `packages/memory/src/plugin.ts` (`memory:unforget`, about 1311 to 1375; the call of `heedForgets`, 1826), `packages/memory/src/changes.ts:412-447`, `packages/memory/src/observer.ts:277-291` (the comment on `SavableFn`)
- Test: `packages/memory/src/__tests__/forget-all.test.ts`, first `describe`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: `heedForgets(forgets, allRows, holds: () => Promise<Holds | undefined>)`. Its `savable` takes `S extends TwinCandidate`.

**Decided:**
- **The button.** Work out the names from the rows and headings the handler has already read. `hold(...)` with the thing's own ids, before the first row is forgotten. If nothing of the thing was left to forget, take it back: no Undo could. If a later step throws, read the memories again and take it back only when none of the thing's own is closed. When they can't be read, keep it: Undo on any of its lines under "Recently forgotten" lets go of it.
- **Undo, right away and under "Recently forgotten".** In `memory:unforget`, `liftForRows` with the same ids that are reinstated, and **before** they are. The other way round, a failure would leave the memories back and their name still held, and nothing would say why nothing new is noted.
- **The pass.** `savable` is the last check before the write and fails closed. It drops what is over a held name, then does what it did. A Forget in the same chat still gives `undefined` first. Dropped facts count in the existing `retracted` of `memory_observer_run`.
- `readable` asks for the held names too, and ignores the answer. When the key can't be opened no pass can save, so none should pay for a model call.
- Sorting the pages needs nothing. `memory:remember` and `memory:correct` carry a person's own words: they aren't checked and lift nothing.

**Tests** (in the prototype's file; the set-up forgets through `memory:pages` and `memory:forget-thing`, and learns through `chat:end`):
- `nothing new that names it is learned, and its heading stays away`: after "Forget all of" Harrowgate Foods, a chat gives `user: has_contract_worth: £48,000 a year with Harrowgate Foods`, `ines_calloway: works_at: Harrowgate Foods`, `harrowgate: renews: in May` and `user: likes: green tea`. Open are only green tea and the other thing's memory; the run logs `{ retracted: 3, recorded: 1 }`; no log line has a name.
- `Undo: it is learned again` and `"Forget this" holds nothing`
- `erased after 30 days, it is still held, and no stored byte has the name`
- `a second press has an Undo of its own, and what the person types is saved all the same`
- `Undo that can not take the name back brings nothing back, and works the second time`
- `a lost key: no second one is made, and nothing is forgotten`
- `the name can not be written: nothing is forgotten`, `the key can not be opened: nothing is forgotten`, `the memories can not be forgotten: nothing is held`
- `a key that can not be opened: no model call, nothing is learned, and once it can be the same turns are`
- `pressed while the model reads the chat`
- `the names of a deleted agent go, and of no other`, `one that can not be read is left out, and said`

- [ ] **Step 1:** Put the first `describe` in place. Run `pnpm --filter @ax/memory test forget-all`. Expected: 11 of 14 FAIL. The first one, because what the chat said about Harrowgate Foods is in memory: that is finding D.
- [ ] **Step 2:** Change the button and `memory:unforget`. The tests about Undo, a second press, a lost key and a failed store pass.
- [ ] **Step 3:** Change `heedForgets` and its call. Correct the comments on `SavableFn` and on `heedForgets`: both speak only of what was forgotten in the same chat.
- [ ] **Step 4:** Run `pnpm --filter @ax/memory test`. Expected: all pass.
- [ ] **Step 5:** Commit: `fix(memory): "Forget all of" holds in the chats after it`

### Task 4: The agent's own notes and corrections [tier: sensitive]

Decides what a model's tool call may do, so it needs `security-checklist`.

**Files:**
- Modify: `packages/memory/src/failure.ts:107-122`, `packages/memory/src/note-tool.ts` (the handler, about 440 to 545), `packages/memory/src/change-tools.ts` (`registerMemoryFix`, about 490 to 515)
- Test: `packages/memory/src/__tests__/forget-all.test.ts`, second `describe`; `packages/memory/src/__tests__/erase.test.ts:2423` (one expectation)

**Interfaces:**
- Consumes: `readHolds`, `liftAsked`, `Holds`; `askFirst.refused` and `askFirst.answered`; `audienceOf` and `isAttendedTurn` (`@ax/core`).
- Produces: `askFirstMessages(...)` gets the key `everything`; `NOT_THIS_HERE_MESSAGE` in `failure.ts`; `othersMayHear(ctx)` in `holds.ts`.

**The texts:**
- `everything`: "The person had everything about this forgotten. Ask them whether you may remember things about it again." and then the sentence the other two end with.
- `NOT_BY_YOURSELF_MESSAGE` (`note-tool.ts`): "If the person asked you in this message to remember this, your next step is to call this again in the same words, with asked: true. Don't answer them before that. If they only mentioned it, leave it: they had everything about it forgotten. Then just answer what they wrote about, and say nothing about notes or memory."
- `NOT_THIS_HERE_MESSAGE`: "this can't be saved from this conversation, whatever the wording."

**`memory_note`.** Read the held names where the notes of erased memories are read, in the same `try`, so that an unreadable key does what it does today. The note is stopped when it names something held, unless memory says the very same already, or the person just answered about this very note (`saysTheSame`). An answer about another note doesn't count, even when both name the same thing: it can have been a no. This check stands before the one for a forgotten value. Then, in this order:
1. Others may hear the answer, on any agent: a turn with a shared audience, an outsider's, or a scheduled task's, whose text can end up anywhere (`othersMayHear`). Or they may not change this memory: a member who isn't an owner, in a private chat too, because the page doesn't show them what was forgotten. `NOT_THIS_HERE_MESSAGE`, in a channel to the owner too. Nothing is remembered as refused or asked there, and no yes counts, so the held names are read there whatever was answered, and a key that can't be opened saves nothing. An owner lifts it in a private chat or on the Memory page.
2. They were asked and answered, and the agent left out `asked`: the existing "call this again" answer.
3. Without `asked`: `NOT_BY_YOURSELF_MESSAGE`, and nothing is remembered as asked.
4. With `asked`: `askFirst.refused`, and the question.
5. The same, but they were just asked about the same thing with another note, or in other words: `ASKED_ABOUT_ANOTHER_MESSAGE` instead of the question. It says both ways out: after a yes, the call they were asked about, if it wasn't made yet; otherwise, ask about this one.

Right after this check, with `asked` and an answer about this very note: `await liftAsked(bus, ctx, question)`, with the note they were asked about. Its capitals can be others, and they decide what is a name. Not later: a yes counts also when memory says it already and nothing is written.

**`memory_fix`.** The same read and the same check, for the new value. It is free when the memory being corrected already names the thing. Otherwise 1 as above, or the question, unless they just answered about this very correction. Only after such an answer `liftAsked`, before the first write or the answer "already corrected". Not for a name that the memory to correct says itself: that needed no yes, and `memory_fix` has no `asked` that tells a yes from a no.

**Tests** (in the prototype's file):
- `a note of its own is refused and not asked about`: refused; the person's next message; with `asked` the question; the next message; without `asked` the "call this again" answer; with it saved, nothing is held, and a later chat is learned from.
- `a yes to one is no yes to the other`: "Harrowgate and Orbell" after a yes to Harrowgate asks again, and both stay held.
- `an answer to another question leaves it held`: notes and fixes that name the thing, after a "no" to another one.
- `a yes counts also when the name can not be let go: the note is saved, and the log says so`
- `a key that can not be opened: a note asked for gets the question, and after the yes it is saved`
- `where others may hear of it`: owner, member, somebody from outside, a turn nobody can place and a scheduled task, for a note and a correction. No answer matches `/forgotten|person had/i`, a yes given alone doesn't count there, nor the other way round, and the owner alone still gets the question.
- `a fix that brings the name in asks`, and one on a memory that has the name already doesn't.
- on a shared agent, somebody who is not its owner gets the same as in a channel, also alone with it

- [ ] **Step 1:** Put the second `describe` in place. Run `pnpm --filter @ax/memory test forget-all`. Expected: these 7 FAIL, because the notes are saved. The 14 of Task 3 pass.
- [ ] **Step 2:** Add the texts, then the checks.
- [ ] **Step 3:** Run `pnpm --filter @ax/memory test`. Expected: one failure, `both are done, for a thing forgotten whole too, and the sort never sees the notes` (`erase.test.ts`). It forgets a whole thing, and its note names that thing. So the first `note(env)` in it gets the wider question now: expect "Ask them whether you may remember things about it again" there. The tests after it, which forget one memory, keep the old one.
- [ ] **Step 4:** Run it again. Expected: all pass.
- [ ] **Step 5:** Commit: `feat(memory): the agent asks before it notes something about a forgotten thing`

### Task 5: The page says what it does [tier: mechanical]

**Files** (all in `packages/channel-web`):
- Modify: `src/components/workspace/memory-copy.ts` (beside `MEMORY_LINE_FORGOTTEN`), `src/components/workspace/MemoryLines.tsx`, `src/lib/use-memory-pages.ts:342`
- Test: `src/components/workspace/__tests__/MemoryTopicPage.test.tsx` (5 tests), `src/components/workspace/__tests__/MemoryPage.test.tsx` (2), `src/lib/__tests__/use-memory-pages.test.tsx` (1)
- Story: `stories/Memory.stories.tsx`, `stories/data/memory.ts`, screenshots

**Interfaces, produced:**

```ts
/** The same for everything about one thing. It's the name that is looked for, so that is what this promises. */
export function memoryThingForgotten(agentName: string, name: string): string;
// Forgotten. Juniper won’t remember anything new that mentions “Fellside” unless you ask.
```

**Decided:**
- The whole sentence is the row's `title`. The keyboard lands on the title, and a screen reader says only that. It is a plain string, like "Everything about “Fellside”": the part takes nothing else.
- Only for a whole thing, and only there with `wrapTitle`. The row after "Forget this" goes on saying "Forgotten." and keeps its height.
- When the answer has no ids, somebody else had forgotten it already. Then `made` has no `thing`, and the row says "Forgotten.", without an Undo.
- `Lines` (the context) gets `agentName`. The helper under "Recently forgotten" stays as it is: it speaks of the memories, and they do go after 30 days.

- [ ] **Step 1:** Change the expectations. In the page tests that press "Forget all of": the new sentence, with the thing's own name (Fellside, Quarry, Harbor Dental), and the focus on it. `there was nothing left to forget: no Undo` goes on expecting "Forgotten.". In `use-memory-pages.test.tsx`, `that somebody else had forgotten a moment before has nothing to take back`: no `thing`.
- [ ] **Step 2:** Run `pnpm --filter @ax/channel-web test src/components/workspace/__tests__/Memory src/components/workspace/__tests__/memory-copy src/lib/__tests__/use-memory-pages`. Expected: 8 FAIL.
- [ ] **Step 3:** Make the change. Run it again. Expected: 434 pass.
- [ ] **Step 4:** Add the story `ForgottenWhole`: `press([FELLSIDE_LINE, 'Forget all of “Fellside”'], /^Forgotten\. Juniper/)`, with the answer `POST …/memory/forget-thing` → `{ ids: ['memory-gone-5'] }` in `stories/data/memory.ts`. Run `pnpm --filter @ax/channel-web stories:update` and look at the four screenshots, the phone one for the wrapped sentence. No other screenshot may change.
- [ ] **Step 5:** Commit: `feat(channel-web): say what "Forget all of" does from now on`

### Task 6: End to end, and the words around it [tier: integration]

**Files:**
- Test: `presets/memory/src/__tests__/canary.test.ts`
- Modify: `docs/runbooks/forgotten-memories.md`, `deploy/charts/ax-next/templates/_helpers.tpl:410-414`, `packages/memory/src/plugin.ts:431-432`, `packages/memory/src/types.ts:432-440`
- Docs: the decisions shard `.claude/memory/decisions/2027-01-01-forget-all-stays-forgotten.md` is written; add what the build decides

**The canary**, over the real routes, stores and hooks:
- A new test in "the agent asks before a forgotten memory comes back": `everything about one thing: not learned from the chats after it, until they say yes`. A new agent with `sortedAgentId` set to it (and back to `''` at the end); remember `Fellside: renewal: in March` and `Harrow: contact: Priya`; read the pages until they are sorted; `memory('forget-thing', …)`. A `chat:end` with `user: has meeting with: Fellside on Thursday` and `user: has pet: a dog named Rex`: `factRows` has Rex and not the meeting. `memory_note` for `Fellside: renewal: in May` with `asked: true` is refused with the new question; after `askAndHear(…, 'Yes, please.')` it is saved. Another chat with "Fellside on Friday" is learned from.
- In `leaves nothing of a deleted agent, and everything of another` (3288; `kinds` is at 3315): store one `memory:held:<agent id>:x` for each of the two agents and add `'memory:held:'` to `kinds`.

**The runbook:**
- After "An Undo during a sweep wins…", a new section "After "Forget all of"": "When someone presses "Forget all of" on the Memory page, the agent also stops noting anything new that mentions that thing. We look for its name and its short form ("Harrowgate" for "Harrowgate Foods") in the whole memory. What doesn't say the name is still learned, for instance a note about a contact there. What a person types on the page is always saved. It ends with Undo, right after the press or later under "Recently forgotten" on the Memory page, or when the agent asks and the person says yes. The 30 days don't end it."
- "Deleting an agent removes its notes" also names the names it holds back. Row `deleted-notes` also lists `memory:held:<agent id>:`.
- "What stays" gets "**Names that are held back.** Keyed hashes of them, and the ids of the memories that went. Not the names themselves." "Could still guess common words" becomes "common words and names".
- "If `AX_CREDENTIALS_KEY` is lost or changed": an agent that holds names back stops learning after a chat until the key is there again, and then goes on where it stopped; "Forget all of" fails and forgets nothing. "Forgetting" in "What a person asks for still works" becomes "“Forget this”". If the old key is gone for good, delete the values under `memory:held:` as well.
- "Going back to the release before this one": it doesn't know the held names, so things can be learned again. They count again afterwards. An agent deleted meanwhile leaves them behind: delete `memory:held:<agent id>:` by hand.
- Log table: `memory_held_lift_failed` (warn): "A held name should have gone, after a yes or a press that failed, and couldn't. It stays held." `memory_forgotten_note_unreadable`: "a stored note or held name".

**Lines that go stale:** the chart helper says that the daily erase makes the key (now the button does, too); `NO_NOTES_DEGRADATION` gets ", and what "Forget all of" took away can be learned again"; `types.ts` on `MemoryForgetThingInput`: nothing new that names the thing is noted either, and `memory:unforget` with the ids ends that.

- [ ] **Step 1:** Write the two canary changes. Run `pnpm build`, then `pnpm --filter @ax/preset-memory test canary` (Docker; `DOCKER_HOST` as in CLAUDE.md). Expected: pass. To see the new one fail once, take the third argument out of the `heedForgets` call, build and run, then put it back.
- [ ] **Step 2:** Change the runbook, the chart helper and the comments. `grep -rn "Only the sweep\|same conversation" packages/memory/src`: nothing is left that this change made untrue.
- [ ] **Step 3:** Commit: `docs(memory): what "Forget all of" keeps, and what to do when its key is lost`
- [ ] **Step 4:** The gate: `pnpm build && pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts && pnpm lint`.

## After the build, before it ships

Repeat finding D on the test cluster with the real learning model (Muse Ember 1.1), on a made-up agent. Press "Forget all of" a customer. In three new chats, say one of its facts in passing: by the full name, by the short name, and by the contact's first name only. Expected: the first two leave nothing on the page or in the search. The third may be learned; that is a known limit. Then say "remember that…" outright: one question, and after the yes it is saved and the next chat is learned from. Press Undo after another "Forget all of": all of it is back.

## For the pull request

**Boundary review:** no hook signature changes. `memory:forget-thing` and `memory:unforget` keep input and output, and so do their routes. No new hook, and no field that only one store would know. Nothing on the wire changes.

```
## Security review
- Sandbox: No new capability. Uses the storage and envelope hooks @ax/memory already calls. New stored documents under `memory:held:<agent id>:` hold keyed hashes and memory ids, no names. They go when the agent is deleted. No files, network, processes or env.
- Injection: Headings and memory text come from models. They are only cut into words, hashed and compared. They reach no log, no prompt and no tool answer: those are fixed strings. Hostile text can at worst make memory keep less. It can't lift a held name by itself: that takes a refusal, a reply that goes out, and the person's next message. As since #1374, the host doesn't see whether that message was a yes. An agent that a pasted text talked into it could go on after any answer. What it saved then shows under its reply, but an Undo there doesn't hold the name again; pressing "Forget all of" once more does. Long text with 200 held names takes about 0.5 s.
- Supply chain: N/A: no package.json or lockfile change.
```
