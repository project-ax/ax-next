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

An agent's Memory page is now organised by topic and by thing, in plain sentences, instead of one long list. Whoever may change an agent's memory can press a line to correct or forget it, forget everything about one thing, and bring back what was forgotten in the last 30 days. In a chat, "Memories used" and "Learned in this chat" open the same dialog. Drafts, reminders and personal details like health or pay aren't listed on the page, though search still finds them.

One change to who may do what: on a personal agent that's shared with you, only its owners can now change or forget what it remembers on the page too. Asking in a chat already worked that way. On a team agent, anyone who uses it still can. Everyone can still read and search.

Also: a row in a list can show its whole title. Calls to current Claude models no longer send a `temperature`, and a call that asks for reasoning effort sends an effort level instead of a thinking budget.

The page needs a second credential to sort, and it's optional: `provider:anthropic` (or `ANTHROPIC_API_KEY`, which the chart's `anthropic.apiKey` sets). It uses Claude Sonnet, at most 150 calls per person per day. Without it the page says the agent can't sort what it remembers, and search and everything else still work. Learning from chats still needs `provider:openrouter`.

For plugin authors: `memory:pages` and `memory:forget-thing` are new. `memory:correct` now takes `{ ids, value }` and answers `{ saved: [{ id, value, replaced }] }`, and `memory:uncorrect` takes `{ saved: [{ id, replaced }] }`. `memory:forget` takes `correctedToo: true`, which also forgets what a person had corrected to these memories. `memory:correct`, `memory:forget` and `memory:forget-thing` refuse with `not-in-use` when what they name isn't in use any more. On a shared personal agent, `memory:remember`, `memory:correct`, `memory:uncorrect`, `memory:forget`, `memory:unforget` and `memory:forget-thing` refuse a non-owner with `forbidden`, and the routes answer 403. `memory:facts:revert` takes a list in `restore`. And `POST …/memory/recall` needs a `query` or a `conversationId`: it refuses `{}`, and no longer takes `profile` or `history`.
