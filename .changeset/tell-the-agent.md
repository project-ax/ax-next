---
"@ax/channel-web": minor
"@ax/memory": minor
"@ax/tool-policy": minor
"@ax/agent-identity-templates": patch
---

Tell your agent "forget that" or "that's wrong" in a chat, and it does it. No trip to the Memory page.

- **You see what it did.** The brain icon under the reply says **Forgotten** or **Updated**. Open it to read what changed. Notes the agent decides to save on its own don't show a word there.
- **You can take it back.** Undo is right there, for as long as it can still be undone. Afterwards it says **Undone**. In Slack there is no icon: the agent says what it did, and "remember that again" brings it back.
- **The chat doesn't teach it back.** Once you've had something forgotten in a chat, we learn only from what is said after that. Anything you told the agent just before may need saying again. If you bring the same thing up again in other words, it can still be learned as something new.
- **Only when you ask.** The agent can only change memories it has just looked up in that chat. It can't do it in a scheduled task, or for somebody from outside in Slack. On a personal agent you share, only its owners can have memories changed.

An agent already in an open chat may still know what you had it forget, because it's right there in the conversation. The next chat starts without it. If an admin picked an agent's tools by hand, tick `memory_forget` and `memory_fix` too.
