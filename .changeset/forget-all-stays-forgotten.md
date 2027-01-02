---
"@ax/memory": patch
"@ax/channel-web": patch
---

"Forget all of" on the Memory page now keeps it forgotten.

Until now it cleared what was there, and the next chat could bring it right back. Now your agent also stops noting anything new that mentions that name, in any chat, until you ask. The page says so in the line's place: "Forgotten. Juniper won’t remember anything new that mentions “Harrowgate Foods” unless you ask."

To end it, press Undo, right away or later under "Recently forgotten". Or tell your agent to remember something about it: it asks whether it may, and a yes counts for all of it. What you type on the Memory page yourself is always saved.

We look for the name, and that isn't perfect:

- **It knows the short form**, "Harrowgate" for "Harrowgate Foods". It can miss what doesn't say the name: a note about your contact there, initials, a misspelling. It can also miss a short form in small letters, like "harrowgate".
- **It can hold back too much:** something about somebody else that mentions the name, or another person with the same first name.
- **Only that button does it.** "Forget this", and asking your agent in a chat to forget everything about something, still forget memories one by one.

On an agent you share, only who may change its memory can press it, and it counts in everyone's chats. In a channel, in a scheduled task, and to everybody else, the agent only says that it can't save this here. It doesn't say what was forgotten.

That goes for people too. After "Forget all of" a colleague, a shared agent also learns nothing that they tell it about themselves, and they only hear that it can't be saved here. If they may change its memory as well, it asks them. What the agent knows of them under other headings stays.

It doesn't end after 30 days, when the memories are erased for good. So we keep the names, scrambled and with no readable word in them, until you end it or delete the agent.

If you run the host: an agent that holds names back stops learning after chats while `AX_CREDENTIALS_KEY` doesn't open its key, because nobody can tell then what was forgotten. `memory_observer_failed` says so, with `code: decrypt-failed`. `docs/runbooks/forgotten-memories.md` has the steps. `memory_held_lift_failed` is new, and faults with that key now have codes of their own (`forgotten-key-missing` and the like) instead of `invalid-return`.
