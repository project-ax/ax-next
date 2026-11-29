---
'@ax/chat-orchestrator': patch
---

A conversation's dev services no longer switch themselves off when the list of the agent's connectors can't be read for a moment. The sandbox that starts during the hiccup still goes without its services, as before. But the conversation remembers that it asked for them, so its next sandbox tries to start them again without the agent having to ask. A read that keeps failing is another matter: if the next sandbox can't read the connectors either, the services are turned off, so a stuck read can't restart the sandbox on every turn.
