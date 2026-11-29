---
'@ax/chat-orchestrator': patch
---

A conversation's dev services no longer switch themselves off when the list of the agent's connectors can't be read for a moment. The sandbox that starts during the hiccup still goes without them, as before. But the conversation remembers that it asked for them, so its next sandbox starts them again without the agent having to ask.
