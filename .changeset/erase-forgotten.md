---
"@ax/memory": patch
"@ax/session-postgres": patch
---

What you have your agent forget is erased for good after 30 days.

Until now a forgotten memory was only hidden. Now we delete it, with its older versions and the copies we kept: what "memories used" and the lines under a reply said about it, and the agent's memory files. Undo works until then. We can't bring it back afterwards.

- **The chats stay as they are.** What you wrote in a chat is still there.
- **It stays forgotten.** We keep a scrambled note of it, with no words in it, so that a later chat doesn't teach it to your agent again. You can still ask your agent to remember it.
- **What you had forgotten before this release** gets its 30 days from the first daily clean-up after it.
- **Deleting an agent** now removes its memory files too.

Now and then a forgotten memory stays longer than 30 days, still hidden, because erasing it would change what your agent remembers.

The text an agent gets at the start of a chat holds its memory as well. We now empty our copy of that after 7 days.
