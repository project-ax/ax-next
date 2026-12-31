# Ask Before Remembering Again: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** What a person had forgotten comes back through the agent only after the agent asked and the person sent their next message.

**Architecture:** Today `memory_note` believes the agent: `asked: true` lifts the refusal. The host will check instead. `@ax/memory` remembers which note it refused in which chat, and hears when the reply goes out (`chat:turn-end`) and when the same person's next message comes in (`chat:start`). Only then does `asked: true` count for a forgotten thing. All of it is in the host's memory, nothing is stored.

**Tech stack:** TypeScript, the hook bus, vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-simpler-memory-design.md`, step 2 (branch `design/simpler-ax`): "After step 1 the agent can still save a forgotten thing again on its own idea. This step lets it do that only when you asked, and has it offer when you plainly say the thing is true again."

## Why

On the test cluster, the person only mentioned a forgotten thing. Claude Haiku 4.5 brought it back in 1 of 12 chats, once with `asked: true` on its very first call. Claude Sonnet 4.6: 0 of 12. The refusal's own words tell the agent how to get around it. The owner of the project agreed on 2026-12-30 to one extra question, also for someone who asks outright.

## Global Constraints

- "A forgotten memory comes back only on purpose."
- The host decides. No word rules on what the person wrote, and no model that judges it.
- `asked` keeps its other meaning: a note the person asked for gets its word and Undo under the reply. For a thing nobody forgot nothing changes, not even a question.
- Undo and "remember again" on a page stay as they are: a person does those themselves.
- No log line holds a memory's text. No hook payload changes. No import between plugins. No new package.
- Made-up data only. The repo is public.

## Task 1: The host checks that the person was asked [tier: sensitive]

**Files:**
- Create: `packages/memory/src/ask-first.ts`
- Modify: `packages/memory/src/{note-tool,change-tools,plugin}.ts`, the plugin's manifest (`subscribes`), `deploy/charts/ax-next/templates/_helpers.tpl` (one line in the list above `validateHostReplicas`: with two replicas an answer can reach the one that never asked, and the agent asks again)
- Test: `packages/memory/src/__tests__/{ask-first,note-tool,change-tools,surface,shared-agent}.test.ts`, `presets/memory/src/__tests__/{canary,boot-graph}.test.ts`
- Docs: a shard, `.claude/memory/decisions/2026-12-30-ask-before-remembering.md`

**Interfaces, produced:**
```ts
export interface AskFirst {
  /** A note that says something the person took back was refused. The agent has to ask. */
  refused(ctx: AgentContext, note: TwinCandidate): void;
  /** What this person was asked about, while this turn is about the message they sent next. */
  answered(ctx: AgentContext): readonly TwinCandidate[];
  /** `chat:turn-end` of the assistant: the reply is out. */
  replied(ctx: AgentContext): void;
  /** `chat:start`: a person's new message. */
  message(ctx: AgentContext): void;
}
export function createAskFirst(): AskFirst;
```

**The rule.** For each agent, person and conversation (`conversationOf(ctx)`) a refused note goes through three states:

| state | from | to the next |
|---|---|---|
| `refused` | the refusal | `replied`: the reply it was refused in is out |
| `asked` | | `message` from the same person |
| `answered` | | the same person's next `message` drops it |

- `answered` lists only what is `answered`, for that whole turn, so a save that failed can be tried again.
- A refusal of a note that is `answered` leaves it `answered`: the agent forgot to say `asked`. In any other state a refusal starts again at `refused`.
- A message that comes in while the agent is still working on the reply finds `refused` and changes nothing: that person hasn't read a question yet.
- Somebody else's message in the same conversation changes nothing for this person.
- Is it the same thing? A note says a forgotten thing again when it has every word of its value, in order, whatever the two labels: "allergy: shellfish" after "allergic to: shellfish". The words of the note's own label count too, unless something in use has that label already: "anniversary with Rosa: tenth" after "partner: Rosa". The same when both start the same, up to the first comma or bracket: "lives in: Quorrabury", or "lives in: Quorrabury, England", after "location: Quorrabury, Norfolk". That one needs no question while memory shows all that the note repeats of the forgotten thing, under the note's label or the forgotten thing's. When the note is any other part of it, the label has to be the same. This is for the two tools; the pass after a chat goes by the label, as before. Each forgotten thing a note says again needs its own question, unless something in use says all of it: a row memory shows under the note's own label, or a note this person just answered about under any. For a note with the forgotten thing's own label such an answer counts only when it was about that label: a yes to "likes: peanuts" doesn't bring back "allergic to: peanuts". What memory shows again, under its own label and with its own value, isn't gone any more, whatever the note's label: with "partner: Rosa" back, "gift idea: silver earrings for Rosa" needs no question. "Seattle" and "Seattle, 98 Pine Street" both forgotten: a yes to "Seattle" brings back "Seattle", and the address asks. Only "Seattle" forgotten: "Seattle, Washington" then needs no second question. Under a label of its own slot, one marked never right is only the very value.
- A turn with no conversation, and one nobody attends, can't be asked: no answers there.
- Bounds: 20 notes a conversation, 1,000 conversations, oldest out first. After a restart the agent asks again.
- Both events are heard always, also where the after-chat learning is off. Neither listener may throw, wait, or veto a message.

**Where it counts.**
- `memory_note`: wherever `asked` lifts a refusal today, for a forgotten thing and for one marked never right, erased or not, it takes `asked` and the answer. Everywhere else `asked` works as before.
- `memory_fix`: a new value that is a forgotten or never-right thing is the same way around, and has no check for a forgotten one today. It gets the same refusal, before anything is closed or written down. `memory_fix` has no `asked`, and needs none: calling it again after the yes is enough. A correction of a spelling of what is in use now is not a forgotten thing coming back, by the rule above. A forgotten detail of it is.
- The refusals where nobody here can ask (`FOR_GOOD`) stay.

**The words.** They must not tell the agent a way around.

| | |
|---|---|
| forgotten, not asked yet | `This says something the person had taken out of memory. Ask them whether to remember it again. Only if they say yes in their next message, call this again in the same words, with asked: true.` |
| never right, not asked yet | `This says something the person marked as never right. Ask them whether it is right after all. Only if they say yes in their next message, call this again in the same words, with asked: true.` |
| either, `answered`, without `asked` | `The person had this taken out of memory, and you asked about it. If they said yes, call this again with asked: true.` |
| the notes of erased ones can't be read | `It can't be checked whether the person had this forgotten. Ask them whether to remember it. Only if they say yes in their next message, call this again in the same words, with asked: true.` |
| the three questions in `memory_fix` | the end is `call this again with the same value.` |
| the `asked` field | `true only when the person asked you, in this message, to remember this, or just said yes when you asked. Leave it out for a note you decided to save.` |

- [ ] **Step 1: Write the failing tests.** On the real engine, driving the events the host fires:
  - `asked on the first call`: refused, nothing written, and again on every further call in that turn.
  - `asked, answered, saved`: refused, `chat:turn-end`, `chat:start`, `asked: true`: saved, with its word and Undo, by the rules of today. The same for an erased one, and for one marked never right.
  - `an outright ask` gets the question too.
  - `a yes counts once`: two messages later it is refused again.
  - `another message while the agent was still writing` isn't an answer.
  - `another person's message` isn't, and doesn't use up the answer of the one who was asked.
  - `a yes to one thing brings back no other`. `another spelling of the same thing` does come back.
  - `the save failed`: the same turn can try again.
  - `without asked after the yes`: refused with the third text, and `asked: true` works after it.
  - `a fix to a forgotten value`: refused, nothing closed, no line under the reply. After question and answer it works, and Undo brings back what the fix changed.
  - `a thing nobody forgot`: `asked: true` saves at once, as today.
  - `a routine, an outsider, a member who isn't an owner`: as today.
  - `with the after-chat learning off` it works too. `a chat:start with no conversation` does nothing.
  - The bounds: the 21st note and the 1,001st conversation push out the oldest.
  - The canary: a forgotten memory, the question, the yes, through the real preset with the events in the order the host sends them.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Older tests that say `asked: true` once and expect a forgotten thing back now go through question and answer; keep what each of them checks.
- [ ] **Step 4: Run** `pnpm --filter @ax/memory test`, `@ax/preset-memory`, `presets/k8s`, `pnpm build`, `pnpm lint`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(memory): the agent asks before a forgotten memory comes back`
