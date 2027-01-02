---
'@ax/core': patch
'@ax/memory': patch
'@ax/memory-facts-postgres': patch
'@ax/memory-facts-sqlite': patch
---

Three things we found while checking our own locks.

On an agent that several people use, a memory could be saved about plain "you". Whoever read it next was "you", so a colleague's fact looked like their own. Such a memory now reads "someone", on the Memory page, in what the agent is told, and in the files it can search. In a shared conversation the agent no longer saves one: it's asked to say who it means. On such an agent, a memory filed under somebody's internal user id doesn't show that id either, not even when a hidden character or an underscore disguises it. Your own chats with an agent that only you use still say "you".

Some characters draw nothing on the screen, and a model still reads them. A memory could carry a hidden sentence that way, past anyone checking it. Memories now lose those characters on their way to the model and to the agent's files. The ones that Persian, Khmer and emoji need stay. Files from before are cleaned the next time that agent's memory is written out, and forgetting something still finds it in them.

When learning from a chat failed, the log line held the whole error, and an error can quote what somebody said. Those lines now have the error's codes only: `code`, `causeCode`, `name`, `causeName`, `hookName` and `plugin` in place of `err`. Memory's own errors each have a `code` now, so two different problems don't leave the same line. Event names and levels are the same. If you have an alert that reads `err` on `memory_observer_failed`, `memory_no_llm_credential`, `memory_note_failed` or `memory_facts_purge_for_deleted_agent_failed`, point it at `code`.
