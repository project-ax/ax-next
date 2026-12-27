# Decisions: a chat that forgets doesn't teach it back (tell-the-agent, 2026-12-27)

| Date | Decision | Why |
|---|---|---|
| 2026-12-27 | The pass that learns from a chat never reads the message that asked to forget, nor its reply (`withoutForgetTurns`). Undo doesn't change that. | Haiku 5.5 saved "User asked the assistant to forget that they live in Seattle" in 12 of 16 made-up chats. After Undo that line would be about a memory that is back. |
| 2026-12-27 | Which message asked goes by time, like "memories used". One sent right before it with no reply in between goes too. | A message can be sent while the agent is still on the last one, and then the last one is the one that asked. |
| 2026-12-27 | In that chat, nothing is saved that has every word of a forgotten value, or only words of it, in any order, under any label or subject (`oneWithinTheOther`). The list is read again when the model has answered, and if it can't be read nothing is saved. | The rest of the chat still says it, and the model picks another label and order. The ban lasts one chat, so a wrong one costs a line of news. Between chats the order still counts: Boston to Denver is not Denver to Boston. A Forget can come while the model is reading. |
| 2026-12-27 | "Still forgotten" is per memory: not once its row is open again, nor once a note or the person put the same value back since. A row learned from another chat doesn't count. | Undo can take back one of two. Only what someone asked for brings a memory back. |
| 2026-12-27 | Messages without times (`chat:end`'s own) aren't read at all once something was forgotten in the chat. | Nothing says which one asked. The hosts we ship have a transcript, so this is only for a chat the transcript store never saw. |
| 2026-12-27 | A note about the time before the person's own memory is saved as history. Any other asked note beside it is refused, and points at `memory_fix`, or at `when` for the past. | "I used to work at Globex" must not overwrite Acme. The engine doesn't end such a note, because an agent's note never answers to the person's row: it stays an open line with its old date, in search too. The profile shows theirs. |

**Measured** with the real prompt on Haiku 5.5, made-up chats, through the real tool. 16 chats with only the request: **0 of 16** saved it back, and none called the model. Longer chats, where an earlier message mentions the memory (two runs each, "before" one run):

| 8 chats | Saved it in some wording | Kept a trace that doesn't name it | Learned the unrelated fact |
|---|---|---|---|
| First set | 0, 0 | 1, 2 | 8, 8 |
| Fresh set | **6, 7** | 0, 0 | 8, 8 |
| Fresh set, before "any order" | 7 | 0 | 8 |

**So the check on words is not enough.** The rule was made after seeing the first set, which mostly forgets one word ("Seattle"). The fresh set was written before the rule, and mostly forgets several. There, one word on each side that the other lacks lets the line through: "The Vespa would not start this morning" after "a red Vespa", "two-week trip to Japan in April" after "two weeks in Japan with Hannah in April", "brother Tomas is currently in rehab" after "Tomas, who is in rehab". Open: what to do about it.

**Known limit.** A pass that runs while the asking message still waits for its reply reads that message. It takes a message sent before the last reply came, and a pass in that moment.
