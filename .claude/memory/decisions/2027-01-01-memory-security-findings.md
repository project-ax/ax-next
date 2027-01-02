# Decisions: three security findings in memory (memory-security-findings, 2027-01-01)

| Date | Decision | Why |
|---|---|---|
| 2027-01-01 | A subject stored as plain `you`, `yourself`, `user`, `the user`, `i`, `me` or `myself` reads "someone" where the memory is shared, and in an outsider's turn. Not "a teammate". | Nothing says who was meant. It may be the reader's own, and nothing says it was a member. |
| 2027-01-01 | On an agent only its owner uses, these rows stay as they are. | There "you" is nearly always the owner. |
| 2027-01-01 | A shared turn doesn't store them: they break the speaker rule as `User` does (TASK-1204 step 5). They aren't filed under the member's own key. | `you` may be the agent's word for somebody else. Losing a badly worded fact is better than filing it under the wrong person. |
| 2027-01-01 | A predicate of its own (`readsAsSpeaker`), with one word list that the reserved display names share. `isPersonSubject` isn't widened. | The notes of erased memories go by `isPersonSubject` and can't be made again. |
| 2027-01-01 | The export decides by the agent alone, not by the turn that wrote it. On a shared agent the page about `you` has a hash for a file name. | All sessions read one file, so it mustn't change with whoever wrote it. And an agent lists file names. |
| 2027-01-01 | `escapeStatementText` takes out `hiddenCharacters`, not the class of `replaceSurfaceRewriters`. | The wider class would misspell Persian and Khmer and take emoji apart. |
| 2027-01-01 | The search for an erased value in a file compares without any hidden character, on both sides. | Files from before still hold them. A wrong match costs one rewrite of a file, and a miss leaves an erased value there. |
| 2027-01-01 | `nameWords` looks at a text as it is shown. | U+3164 and its kind draw nothing and count as letters, so `you` with one behind it got past the check and then read as exactly "you". |
| 2027-01-01 | `user:abc` with a hidden character in it, and `User:abc`, count as these words do: not stored in a shared turn, and "someone" when read. `readsAsSpeaker` decides it by how the subject is shown. | `isPersonSubject` reads a subject as written. Once the character is taken out, a raw key would be printed. |
| 2027-01-01 | That check takes an underscore for a space (`_user:abc`, `user_:abc`), because that is how a subject is shown. The exception for a real key (`user:<id>`) goes by the subject as stored. | Otherwise the raw key is printed with a space in front of it. |
| 2027-01-01 | `i` and `me` with an accent that can be seen are other words (`mẹ`, `mè`). | In Vietnamese these are "mother" and "sesame". A false match loses the memory. |
| 2027-01-01 | A subject that nobody can see reads "someone" on shared memory. `readsAsSpeaker` doesn't know it, only `storedSubject`. | A memory without a subject reads as the reader's own. It names nobody, so it doesn't break the speaker rule. |
| 2027-01-01 | In a display name U+2800, U+3164 and U+FFA0 become a space. Not in `nameWords`. | They are drawn as one, so `Bob Smith` could be copied. In `nameWords`, `y` + U+2800 + `ou` would get past the check and still read as "you". |
| 2027-01-01 | In an outsider's turn the injected block says "a teammate" for a member's key without a label. | An agent that was shared once still has such rows, and no names are looked up for it, so the block printed the id. |
| 2027-01-01 | Memory's failure lines log `faultLogFields(err)`. | The logger writes an `err` field's message whole, and a message can quote a memory. |
| 2027-01-01 | What memory itself throws on those paths is a `PluginError` with a code of its own, not `invalid-return` for all. | Of a plain `Error` only the name is left, so every fault gave the same line. Two of them are about the same hook. |

**Accepted limits**

1. Alone with a shared agent, a member can still have `you` stored: private turns are unchanged. It reads "someone", to them too.
2. An old `you` memory on a shared agent can't be fixed by the agent in a shared turn. The Memory page and a private chat still can.
3. Sentences on a shared Memory page that were written before this stay until that thing is written again.
4. The model that learns from a chat still reads the chat as it was typed, hidden characters included.
5. A subject that nobody can see is still stored. Only how it reads has changed.
