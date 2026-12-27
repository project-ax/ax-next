# Forget fix decisions (a forgotten memory stays forgotten)

Vinay approved fixing today's Forget button on its own, ahead of the memory redesign (2026-12-25). Premises read at 13b6d79bf. No board card. The rows dated 2026-12-26 answer three independent reviews and a security check.

| Date | Decision | Rationale | Alternatives |
|---|---|---|---|
| 2026-12-26 | **Ruling (Vinay): a forgotten memory comes back only on purpose.** Undo, or a note the agent saves. Mentioning it in chat isn't enough, whoever does it. | "Say it again and it comes back" was built three times on matching words, and failed review each time: "Show me steakhouses in Denver" brought a move to Denver back, and "Send me the weekly summary on Monday again" was refused. Telling the two apart needs understanding, not words. | Ask a model before saving. Sonnet 5.6 got 164 of 166 made-up cases right and Haiku 5.5 105, so it needs the bigger one: a second model, a cost each time, more to build. Production's own memory model wasn't tested. |
| 2026-12-25 | A forgotten row (`until`, no `closedBy`, no `neverTrue`) is in no `/memory` file. Replaces the TASK-624 rule that it stays as a dated "(until …)" line. | The agent can read every one of those files, so the person's Forget didn't reach it. | Hide it in Recent only: the journals would still hold it. |
| 2026-12-26 | An older REPLACED row holding the forgotten value is left out of the files too, if it was stored before the Forget (`replacedCopiesOfForgotten`). Decided on each export, not stored. Other replaced rows stay. | "Seattle (until …)" from before Boston is still Seattle. The engine can't close a replaced row again, and deciding at read time means Undo needs no extra work. | Mark those rows in the engine: a hook change. |
| 2026-12-26 | The row an undone Fix leaves behind counts as forgotten, like any other that looks it. | The store can't tell the two apart. An exception guessed from who wrote the row let a forgotten value back in after a "never right" Fix (6 of 2,500 random histories, and the security check found it too). | Tell them apart in the engine: a hook change. |
| 2026-12-25 | Not re-learning is a WRITE-time drop in the observer (`hasForgottenTwin`), slotted or not. `profile.ts`'s read rules are unchanged. | Making `isRetracted` cover a Forget was tried on paper and rejected: undoing a Fix that only changed capitals would have hidden the restored memory. | A read-side hide. |
| 2026-12-26 | For closing rows, "the same fact" compares VALUES, not shared words: equal, or one is the other plus detail after a bracket, or after a comma where a list isn't possible (`lives_in`, `birthday`). | The first version used the twin rule (two shared words). Forgetting an old go-live date dropped the new one, and forgetting one address closed another in the same city. The second read every comma as detail, so forgetting "English, Spanish" closed "English". | Keep shared words with a higher count: "Staff" / "Senior Software Engineer" still match. |
| 2026-12-26 | For re-learning a slot-less value, one of the two must hold every word and number of the other (`oneHoldsTheOther`). | Nothing said in chat overrules this check, so it must not swallow a new fact: the summary on Friday is not the one on Monday. A rewording it misses is stored, and the person can forget that too. | Shared words: refuses real news. |
| 2026-12-26 | In no slot, a Forget closes only rows with an EQUAL value. | A relation there can hold a list. Forgetting a wrong "penicillin, amoxicillin" must not take "penicillin" with it. The person sees what stays and can forget it too. | Close the shorter one as well (the second version): loses a true memory without saying so. |
| 2026-12-26 | `memory:forget` reads the whole store once (`memory:facts:scan`, now always a hard dependency), then closes every active copy of the rows named, and any older one that re-opens. It also stops a value forgotten EARLIER from coming back. | Two active copies (different tiers, or no slot), a page a moment old, and a retry after a half-done Forget all answered "done" with the memory still there. The export already reads as much after every change. | Read the newest 200 active slot rows (the first version): misses all three. A read by id: a hook change. |
| 2026-12-26 | Rows are compared with the ones NAMED, never with a copy of them. | Otherwise a chain walks from "Portland, Maine" to "Portland, Oregon". | Compare with everything closed so far. |
| 2026-12-26 | Undo re-opens the copies that Forget closed: the same fact, saved before the named row was forgotten and closed no earlier than it. It answers with only the ids asked about. | Left forgotten, they showed as such in History and kept the value from being learned again. One saved later and forgotten on its own was a second Forget, which this Undo isn't about. | Leave them: Undo that doesn't undo. |
| 2026-12-26 | The re-learn check reads rows with the scope `memory:forget` has: everyone's on an agent whose memory is shared. It feeds the never-right check too. | Bob forgot a memory Alice's chat had saved, and Bob's next chat learned it again. | Keep it owner-scoped: one memory with two rules. |

## Accepted limits

Stays forgotten when the person might expect otherwise:

1. They say it again in chat, and the agent doesn't save a note. In a slot that leaves the older answer current: forget "Seattle", live in Boston, move back to Seattle, and memory says Boston until a note, a Fix or an Undo.
2. The same goes for a longer value that holds the forgotten one: after "coffee", "coffee ice cream" under the same relation isn't learned from chat.
3. Someone fixes "Denver" to "Boston", undoes that Fix, and really moves to Boston later. The undone "Boston" counts as forgotten, so chat alone won't record it. Forgetting "Denver" then doesn't bring an older "Boston" back either.
4. In the chat where the memory was saved, the older duplicate check (TASK-641) still goes by two shared words, as before. Forget "the weekly summary on Monday" there, and "on Friday" isn't learned in that chat. It stays that way because it also catches the reworded copy saved seconds after a Forget.

Comes back, or stays, when it shouldn't:

5. `memory_note` isn't checked: the tool can't tell the person's ask from the agent's own idea.
6. A mention in other words is a new memory: another form ("Denver, CO" for "Denver, Colorado", "$85k" for "$85,000", "March 5, 1980" for "1980-03-05"), another relation, or a detail swapped for another.
7. A Forget closes copies with the same value. One saved in other words from another chat stays until the person forgets it too. So does a longer or shorter one where a comma can start a list ("Acme, Inc." and "Acme").
8. The re-learn check reads the newest 200 rows per subject, so an older forgotten row can be learned again. The fix needs a store filter for retracted rows, a hook change. It belongs with the 30-day deletion, which needs a lasting "don't learn this" record anyway.

Odd histories:

9. Forgetting a row that a DIFFERENT value has already replaced closes the current copies of the forgotten value, if there are any, and Undo then restores nothing. The page only offers Forget on current rows.
10. On a page out of date by a newer copy of the same value, Forget closes both, and Undo brings back only the one shown.
11. A Forget makes one engine call per older copy. 200 copies take about 0.1 s, 1,000 a few seconds.

**Security walk.** Sandbox: narrows what a sandbox can read (forgotten rows leave the read-only `/memory` files); no new path, process, env or network. `memory:forget` and `memory:unforget` now call `memory:facts:scan`, which the export already used, with the scope the close itself is sent with: the caller's own rows on a Just-me agent, the agent's rows where its memory is shared. Nothing read is returned to the caller. The re-learn check compares everyone's rows on a shared agent, as its recall already does. Injection: rows and turns are model output, compared as words and numbers only, never put in a prompt, path or query. A hostile reply can stop itself being stored. It can't bring a forgotten value back in the same words, only as a new memory in other words (limit 6) or by talking the agent into a note (limit 5), as today. Supply chain: N/A, no `package.json` or lockfile change.
