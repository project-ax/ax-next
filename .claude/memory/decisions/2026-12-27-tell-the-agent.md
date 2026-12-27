# Decisions: a chat that forgets doesn't teach it back (tell-the-agent, 2026-12-27)

| Date | Decision | Why |
|---|---|---|
| 2026-12-27 | The pass that learns from a chat never reads the message that asked to forget, nor its reply (`withoutForgetTurns`). Undo doesn't change that. | Haiku 5.5 saved "User asked the assistant to forget that they live in Seattle" in 12 of 16 made-up chats. After Undo that line would be about a memory that is back. |
| 2026-12-27 | Which message asked goes by time, like "memories used". One sent right before it with no reply in between goes too. | A message can be sent while the agent is still on the last one, and then the last one is the one that asked. |
| 2026-12-27 | In that chat, nothing that holds a forgotten value is saved, under any label or subject (`valueHolds`). The list is read again when the model has answered, and if it can't be read nothing is saved. | The rest of the chat still says it, and the model picks another label. A Forget can come while the model is reading. |
| 2026-12-27 | "Still forgotten" is per memory: not once its row is open again, nor once a note or the person put the same value back since. A row learned from another chat doesn't count. | Undo can take back one of two. Only what someone asked for brings a memory back. |
| 2026-12-27 | Messages without times (`chat:end`'s own) aren't read at all once something was forgotten in the chat. | Nothing says which one asked. The hosts we ship have a transcript, so this is only for a chat the transcript store never saw. |

**Measured** with the real prompt on Haiku 5.5, made-up chats, through the real tool:

- 16 chats with only the request: **0 of 16** saved it back, and none called the model.
- 8 longer ones, where an earlier message mentions the memory: **1 of 8** saved it in some wording, in each of two runs. **8 of 8** still learned the unrelated fact. The same 8 without this change (one run): 3 of 8 saved lines with the forgotten value.
- The one: "EUR 40,000 for the Porto offsite" came back as "Porto offsite: EUR 40,000". The words are compared in order. In another chat the treatment stayed out, but "declined a reminder for the Monday dose start" was saved.

**Known limit.** A pass that runs while the asking message still waits for its reply reads that message. It takes a message sent before the last reply came, and a pass in that moment.
