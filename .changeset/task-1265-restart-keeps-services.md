---
'@ax/chat-orchestrator': patch
---

When an agent restarts its sandbox to start dev services, the conversation now keeps those services if something goes wrong after the new sandbox is up and running, such as the turn running out of time or the sandbox crashing. That includes a restart whose sandbox came up without the services because the agent's connectors couldn't be read just then. The next message's sandbox starts them again, so the agent doesn't have to ask twice. A restart that never gets its new sandbox going still turns the services off, as before, so a conversation can't get stuck failing the same way on every message.
