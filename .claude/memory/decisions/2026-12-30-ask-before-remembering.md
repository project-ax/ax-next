# Decisions: the agent asks before a forgotten memory comes back (ask-before-remembering, 2026-12-30)

| Date | Decision | Why |
|---|---|---|
| 2026-12-30 | What the person forgot, or said was never right, comes back through `memory_note` or `memory_fix` only after this: the tool refused it, the reply went out, and the same person sent their next message in that chat. That holds for that one turn (`ask-first.ts`). | `asked: true` is the agent's own word, and a model that wants to save says it on its first call. The host goes by events it sees itself. No word rules, and no model that judges the answer. |
| 2026-12-30 | An outright "remember it after all" gets the question too. | The host can't tell it from a model that only says so. One question more is the smaller harm. |
| 2026-12-30 | `memory_fix` asks as well, before anything is closed. It has no `asked`: calling it again after the answer is enough. What memory shows now needs no question, however it is spelled. | A fix to a forgotten value was a way around, and had no check at all. |
| 2026-12-30 | Each forgotten thing a note says again needs its own question, unless something in use says all of it. In use is what memory shows, and what this person just answered about. With "Seattle" and "Seattle, 98 Pine Street" both forgotten, a yes to "Seattle" brings back "Seattle", and the address asks. With only "Seattle" forgotten, "Seattle, Washington" then needs no second question. | A yes to one thing must not bring back another. And who keeps the city didn't ask for the street. |
| 2026-12-30 | Outside a slot, what is in use counts only when the note says all of that too. | Words can turn a value round there: "tree nuts, not peanuts" in use is no reason to let "peanuts" back. |
| 2026-12-30 | A value marked never right outside a single-valued slot needs the question too, in both tools. In a slot only the very value does, as before. | Nothing hides such a value on a read, so the agent could write it again at once. By the rule for forgotten things, and not by two shared words: "tennis on Thursdays" is right after "tennis on Mondays" was wrong. |
| 2026-12-30 | When the notes of erased memories can't be read, everything asked for, and every fix to a value not in use, gets the question. After the answer the notes aren't needed. A plain note fails as before. | Nobody can say then whether it was forgotten. A lost key costs a question, and never what the person wants kept. |
| 2026-12-30 | The state is in the host's memory only: 20 notes a chat, 1,000 chats, oldest out first. | Losing it costs one more question. Stored, it would be one more copy of what somebody wanted gone. |

**Accepted limits**

1. The host sees that a reply went out and a message came in. It doesn't see whether the reply asked, or whether the answer was yes. What comes back has its line and Undo under the reply.
2. A stopped reply counts as one that went out.
3. A message sent before the host has heard that the reply is out is no answer, and the agent asks again. In Slack, one written in a thread while the agent is still replying is held back until the reply is out. So it counts as the answer, and the real yes after it gets a second question. So does a yes that comes after a message about something else.
4. With two replicas an answer can reach the one that never asked (`ax-next.validateHostReplicas` lists it).
5. No question, as before: the same value under another label (`home_city` for `lives_in`).
6. No question, as before: a value with words around it in a slot ("city: Seattle").
7. No question, as before: the same thing noted about the person by name instead of as the person.
8. A question that wasn't needed: a new note that holds all of something never right, or is part of it. "Green tea" after "tea", outside a slot. A scheduled task, an outsider or a member who isn't an owner gets a refusal there and not a question, so such a note isn't saved.
9. After a yes, a shorter or split wording outside a slot asks once more: "peanuts" after a yes to "peanuts (severe)", or the two halves of "asthma and depression". The words that were asked about always go through, and the refusal tells the agent to use the same ones.
