---
'@ax/memory': minor
'@ax/channel-web': minor
'@ax/memory-facts-contract': minor
'@ax/memory-facts-postgres': minor
'@ax/memory-facts-sqlite': minor
'@project-ax/ui': minor
'@ax/llm-anthropic': patch
'@ax/cli': patch
---

An agent's Memory page is now organised by topic and by thing, in plain sentences, instead of one long list. We can press any line to correct or forget it, forget everything about one thing, search all of it, and bring back what was forgotten in the last 30 days. In a chat, "Memories used" and "Learned in this chat" open the same dialog. Drafts, reminders and personal details like health or pay aren't listed on the page, though search still finds them. Also: a row in a list can show its whole title, and calls to current Claude models ask for an effort level instead of a thinking budget.

The page needs a second credential to sort, and it's optional: `provider:anthropic` (or `ANTHROPIC_API_KEY`, which the chart's `anthropic.apiKey` sets). It uses Claude Sonnet, at most 150 calls per person per day. Without it the page says the agent can't sort what it remembers, and search and everything else still work. Learning from chats still needs `provider:openrouter`.

For plugin authors: `memory:pages` and `memory:forget-thing` are new. `memory:correct` now takes `{ ids, value }` and answers `{ saved: [{ id, value, replaced }] }`, and `memory:uncorrect` takes `{ saved: [{ id, replaced }] }`. `memory:correct`, `memory:forget` and `memory:forget-thing` refuse with `not-in-use` when what they name isn't in use any more. `memory:facts:revert` takes a list in `restore`. And `POST …/memory/recall` refuses `{}`: it needs a `query` or a `conversationId`.
