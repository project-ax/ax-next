# Decisions: erasing forgotten memories for good (erase-forgotten, 2026-12-29)

| Date | Decision | Why |
|---|---|---|
| 2026-12-29 | A forgotten memory is erased 30 days after the Forget. One forgotten before this release gets its 30 days from the first sweep (`memory:erase-since`). The host sweeps about 10 minutes after it starts, then every 24 hours. | "Forget" should end with the words being gone, and Undo needs a time in which they are still there. Nobody was told that an older Forget had a deadline. |
| 2026-12-29 | Erasing takes the forgotten row, its older copies, what "memories used" and the lines under a reply kept of them, and the `/memory` files that hold the words. The chats stay. | Every copy memory keeps. A chat is the person's record of what was said. |
| 2026-12-29 | For each erased memory a note stays: whose it was, and keyed hashes of who it was about and of its words. The key is per agent, sealed with `AX_CREDENTIALS_KEY`. | Without it the next chat teaches the same thing again. Asking to remember it still works. |
| 2026-12-29 | The order is note, snapshots, files, a second reading, row. | A stop at any point leaves the row, or the row's note. The next sweep finishes. |
| 2026-12-29 | The clearing of the files, the second reading and the erase happen in one turn of that agent's files. | An export reads in pages. One that straddled the erase could write an older copy back. |
| 2026-12-29 | Searching one `/memory` file for erased words has a fixed amount of work (`SEARCH_WORK_LIMIT`: 0.1 to 0.4 s at most for the lines tried). Past it the file is deleted. | The words come from memories, and one crafted line held the host up for 20 seconds. A file deleted for nothing is written again. A no could leave erased words in it. |
| 2026-12-29 | An Undo during the sweep wins: the rows are read again just before the erase, and if one was undone, that agent waits for the next sweep. | The store refuses to erase open rows only, and an Undo can bring a row back closed. The person was told it worked. |
| 2026-12-29 | What can't be read stops that agent's turn before anything is erased: the first sweep's time, the agent list, the notes, the key, a scan, the erase's answer. | There is no undo. A later sweep can do what this one didn't. |
| 2026-12-29 | A deleted agent's notes, key, snapshots and `/memory` folder go on `agents:deleted`, not by the sweep noticing that an agent isn't listed. | One short list of agents would take a living agent's notes, and those can't be made again. |
| 2026-12-29 | The sweep acts as no person and asks `agents:resolve` nothing. Its log lines hold counts, ids, stages and error names. | It is the system's own clean-up, and an error's message may quote a memory. |
| 2026-12-29 | What an erase takes along, and the export hides, is an earlier row that says the same, give or take some detail, and was already over at the Forget. One that was still in use stays, also when it says the very same and is replaced later. | "Copy" was read as widely for the erase as for not learning again. There a wrong match costs one lesson. Here it erased history nobody had forgotten, for good. An undone Fix looks like a Forget, so the value alone can't say what somebody forgot. |
| 2026-12-29 | The text a session was started with (`agent_config_json`, `@ax/session-postgres`) is emptied in rows older than 7 days, ended or not: 3 minutes after the host starts, then daily. No hook changes. | It holds the memory block, so an erased memory lived on there. A runner reads it once, when it starts. Going by age also gets the sessions that a crash left unended. |
| 2026-12-30 | The Undo of a Fix whose old memory is no longer there is refused, in both facts stores. In Postgres it locks both rows first, the new one before the old one. | An erase can take the old memory while a page still offers that Undo. It then took the new one out of use as well and said it had worked. A Forget writes the two rows in that order; the other way round they deadlock. |

**Accepted limits**

1. What the agent looked up in a chat stays in that chat, as part of it.
2. Postgres keeps deleted rows on disk until it vacuums, and backups until they expire.
3. An old value can still open again in one rare case: a chat dates two things before a value that was later corrected by the person and erased, and then the newer of the two is forgotten. The end the erased row had set is lost with it.
4. In the chat that asked to forget, the looser "any order" comparison stops after 30 days. The ordinary check goes on.
5. Finding the snapshots reads all of them at once, on days when something is erased.
6. A Forget waits past its 30 days, hidden, when erasing it and its copies would bring a value back: mostly because of an open row with that value, which memory hides, and then until that row is closed. It takes a Forget from before #1366, a row added later by a shared channel or a pass that couldn't read the store, or a Forget that opens an older row again which memory hides. Very rarely it waits for good: when the hidden row was replaced, and is in another slot than the Forget. The sweep logs how many wait.
7. On an agent only one person uses, a shared channel can learn a value again that was forgotten in private, because it can't see that Forget. That is so today. An older shared copy of the value may have hidden it, and then only until the erase.
8. When a value was saved again on purpose after its Forget, the erase also deletes the up-to-date `/memory` files that show it. They come back with the next change or session; a session open at that moment misses them until then.
9. The host remembers a deleted agent's failed clean-up only while it runs. The runbook says what to remove by hand.
10. An earlier version that had already been replaced at the Forget goes along, in a slot or not. The rows can't always say so, and then one old line of history goes, or a forgotten one stays or shows for a while. Never anything in use:
    - "peanuts, shellfish" was replaced by "peanuts, shellfish, eggs", and later "peanuts" is forgotten: the list in use stays, the old line goes. It can't be told from an earlier wording of what was forgotten.
    - After the Forget, an Undo brought back an old one, or what had replaced it, and then that was replaced again or marked never right: the old line goes, although nobody forgot it, and with it the Undo of what replaced it, also a recent one.
    - An undone Fix looks like a Forget: an old copy of its value goes, although nobody forgot it. With it goes the Undo of the Fix that had replaced that copy, a Fix over 30 days old.
    - What had ended an old one was never right, but the correction ranks lower than the old one: that is in use again, and goes once it is replaced. The Undo that goes with it can be a recent one. It takes a save dated in the past, which no page sends, or a chat note dated ahead.
    - The row that had ended a copy is erased too: only the copy's own end is left to go by. With odd dates, or a second Forget that is still waiting, its line can stay, come back or go.
    - A shared agent goes back to "Just me": `/memory` can show a forgotten line until its erase, because the export then reads the owner's memories only.
11. For up to 7 days after a Forget, the text a session was started with still has the words, in the database. Nobody is shown it, and it is gone well before the erase.

An agent deleted before this release keeps its folder and its snapshots, and nothing looks at them again (`docs/runbooks/forgotten-memories.md`).
