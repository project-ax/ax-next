# Decisions: erasing forgotten memories for good (erase-forgotten, 2026-12-29)

| Date | Decision | Why |
|---|---|---|
| 2026-12-29 | A forgotten memory is erased 30 days after the Forget. One forgotten before this release gets its 30 days from the first sweep (`memory:erase-since`). The host sweeps about 10 minutes after it starts, then every 24 hours. | "Forget" should end with the words being gone, and Undo needs a time in which they are still there. Nobody was told that an older Forget had a deadline. |
| 2026-12-29 | Erasing takes the forgotten row, its older copies, what "memories used" and the lines under a reply kept of them, and the `/memory` files that hold the words. The chats stay. | Every copy memory keeps. A chat is the person's record of what was said. |
| 2026-12-29 | For each erased memory a note stays: whose it was, and keyed hashes of who it was about and of its words. The key is per agent, sealed with `AX_CREDENTIALS_KEY`. | Without it the next chat teaches the same thing again. Asking to remember it still works. |
| 2026-12-29 | The order is note, snapshots, files, a second reading, row. | A stop at any point leaves the row, or the row's note. The next sweep finishes. |
| 2026-12-29 | The clearing of the files, the second reading and the erase happen in one turn of that agent's files. | An export reads in pages. One that straddled the erase could write an older copy back. |
| 2026-12-29 | Searching one `/memory` file for erased words has a fixed amount of work (`SEARCH_WORK_LIMIT`, about 100 ms at most for the lines tried). Past it the file is deleted. | The words come from memories, and one crafted line held the host up for 20 seconds. A file deleted for nothing is written again. A no could leave erased words in it. |
| 2026-12-29 | An Undo during the sweep wins: the rows are read again just before the erase, and if one was undone, that agent waits for the next sweep. | The store refuses to erase open rows only, and an Undo can bring a row back closed. The person was told it worked. |
| 2026-12-29 | What can't be read stops that agent's turn before anything is erased: the first sweep's time, the agent list, the notes, the key, a scan, the erase's answer. | There is no undo. A later sweep can do what this one didn't. |
| 2026-12-29 | A deleted agent's notes, key, snapshots and `/memory` folder go on `agents:deleted`, not by the sweep noticing that an agent isn't listed. | One short list of agents would take a living agent's notes, and those can't be made again. |
| 2026-12-29 | The sweep acts as no person and asks `agents:resolve` nothing. Its log lines hold counts, ids, stages and error names. | It is the system's own clean-up, and an error's message may quote a memory. |

**Accepted limits**

1. What the agent looked up in a chat stays in that chat, as part of it.
2. Postgres keeps deleted rows on disk until it vacuums, and backups until they expire.
3. An old value can still open again in one rare case: a chat dates two things before a value that was later corrected by the person and erased, and then the newer of the two is forgotten. The end the erased row had set is lost with it.
4. In the chat that asked to forget, the looser "any order" comparison stops after 30 days. The ordinary check goes on.
5. Finding the snapshots reads all of them at once, on days when something is erased.
6. A Forget waits past its 30 days, hidden, when erasing it and its copies would bring a value back: mostly because of an open row with that value, which memory hides, and then until that row is closed. It takes a Forget from before #1366, or a row added later by a shared channel or a pass that couldn't read the store. Very rarely it waits for good: when the hidden row was replaced, and is in another slot than the Forget. The sweep logs how many wait.
7. On an agent only one person uses, a shared channel can learn a value again that was forgotten in private, because it can't see that Forget. That is so today. An older shared copy of the value may have hidden it, and then only until the erase.
8. When a value was saved again on purpose after its Forget, the erase also deletes the up-to-date `/memory` files that show it. They come back with the next change or session; a session open at that moment misses them until then.
9. The host remembers a deleted agent's failed clean-up only while it runs. The runbook says what to remove by hand.

An agent deleted before this release keeps its folder and its snapshots, and nothing looks at them again (`docs/runbooks/forgotten-memories.md`).
