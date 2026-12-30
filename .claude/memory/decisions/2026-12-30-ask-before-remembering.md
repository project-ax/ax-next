# Decisions: the agent asks before a forgotten memory comes back (ask-before-remembering, 2026-12-30)

| Date | Decision | Why |
|---|---|---|
| 2026-12-30 | What the person forgot, or said was never right, comes back through `memory_note` or `memory_fix` only after this: the tool refused it, the reply went out, and the same person sent their next message in that chat. That holds for that one turn (`ask-first.ts`). | `asked: true` is the agent's own word, and a model that wants to save says it on its first call. The host goes by events it sees itself. No word rules, and no model that judges the answer. |
| 2026-12-30 | An outright "remember it after all" gets the question too. | The host can't tell it from a model that only says so. One question more is the smaller harm. |
| 2026-12-30 | `memory_fix` asks as well, before anything is closed. It has no `asked`: calling it again after the answer is enough. What memory shows now needs no question, however it is spelled. | A fix to a forgotten value was a way around, and had no check at all. |
| 2026-12-30 | A yes covers what the refusing rule takes for the same thing: "Seattle" and "Seattle, Washington" when forgotten, only the very value when never right. | A yes to one thing must not bring back another. |
| 2026-12-30 | When the notes of erased memories can't be read, everything asked for, and every fix to a value not in use, gets the question. After the answer the notes aren't needed. A plain note fails as before. | Nobody can say then whether it was forgotten. A lost key costs a question, and never what the person wants kept. |
| 2026-12-30 | The state is in the host's memory only: 20 notes a chat, 1,000 chats, oldest out first. | Losing it costs one more question. Stored, it would be one more copy of what somebody wanted gone. |

**Accepted limits**

1. The host sees that a reply went out and a message came in. It doesn't see whether the reply asked, or whether the answer was yes. What comes back has its line and Undo under the reply.
2. A stopped reply counts as one that went out. A message refused by a usage limit can use up the answer.
3. A message sent before the host has heard that the reply is out is no answer, and the agent asks again. On a chat's first reply that can take as long as making its title.
4. With two replicas an answer can reach the one that never asked (`ax-next.validateHostReplicas` lists it).
5. Not known for what was forgotten, as before, and so no question: the same under another label (`home_city` for `lives_in`), a value with words around it in a slot ("city: Seattle"), a forgotten detail of something still in use ("Seattle, 98 Pine Street" while "Seattle" is), and a value marked never right outside a single-valued slot.
