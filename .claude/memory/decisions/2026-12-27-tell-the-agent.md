# Decisions: a chat that forgets doesn't teach it back (tell-the-agent, 2026-12-27)

| Date | Decision | Why |
|---|---|---|
| 2026-12-27 | Once something was forgotten in a chat, the pass that learns from it reads only what came after the newest Forget, undone or not (`sinceLastForget`). The reply that did the forgetting is left out too, also when the person went on before it was done. | What was said before is about the forgotten thing in words no rule can match: "The Vespa would not start" after "a red Vespa". Comparing words was tried first, in order and then in any order: 7, then 6 and 7, of 8 fresh chats saved it anyway. The message that asked is left out too: Haiku 5.5 saved "User asked the assistant to forget that they live in Seattle" in 12 of 16. |
| 2026-12-27 | A Forget that comes while the model is reading: nothing of that pass is saved, and the cursor moves on. | All it read came before the Forget, so no later pass would read it either. |
| 2026-12-27 | For what is said after it, nothing is saved that has every word of a forgotten value, or only words of it, in any order, under any label or subject (`oneWithinTheOther`). The list is read again when the model has answered, and if it can't be read nothing is saved. | "What did you forget?", "That was Seattle". The ban lasts one chat, so a wrong one costs a line of news. Between chats the order still counts: Boston to Denver is not Denver to Boston. |
| 2026-12-27 | "Still forgotten" is per memory: not once its row is open again, nor once a note or the person put the same value back since. A row learned from another chat doesn't count. | Undo can take back one of two. Only what someone asked for brings a memory back. |
| 2026-12-27 | Messages without times (`chat:end`'s own) aren't read at all once something was forgotten in the chat. | Nothing says which came after. The hosts we ship have a transcript, so this is only for a chat the transcript store never saw. |
| 2026-12-27 | A note about the time before the person's own memory is saved as history. Any other asked note beside it is refused, and points at `memory_fix`, or at `when` for the past. | "I used to work at Globex" must not overwrite Acme. The engine doesn't end such a note, because an agent's note never answers to the person's row: it stays an open line with its old date, in search too. The profile shows theirs. |

**Measured** with the real prompt on Haiku 5.5, made-up chats, through the real tool, one pass at the end of each chat. Two runs each, both with these numbers ("before this rule": one run). No chat kept a trace that doesn't name the thing.

| Chats | Saved the forgotten thing in some wording | Learned the other fact |
|---|---|---|
| 16 with only the request | 0 of 16, no model call | |
| 16 longer, the thing comes up before the request | 0 of 16 | told before the request: 0 of 11, told after: 5 of 5 |
| 4 where the person goes on after it | 0 of 4 (before this rule 3 of 4) | told after: 4 of 4 |
| 4 where the thing also comes up again after it, in other words | **4 of 4** (before this rule 4 of 4) | told after: 4 of 4 |

**What it costs:** what was said before the request and not read yet is lost, so at most the last few messages, because a pass runs every 4 messages or after 2 quiet minutes.

**Known limits**

- Said again after the request in other words, it is learned again: "my morning 50 mg pill" after "sertraline, 50 mg every morning". The same as in any other chat.
- What an earlier pass already saved stays. That goes for news, and for the forgotten thing in other words: the Forget closes only copies with the same value.
- A pass that runs while the asking message still waits for its reply reads that message. It takes a message sent before the last reply came, and a pass in that moment.
- Asking again to finish a Forget that was half done keeps the first one's time, so the message that asks again is read.
