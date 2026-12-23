---
'@ax/chat-orchestrator': patch
---

When an agent restarts its sandbox to start dev services, the conversation now keeps those services if something goes wrong after the new sandbox is up: the turn runs out of time, the agent stops unexpectedly, or the restart happened while the agent's connectors couldn't be read. The next message's sandbox starts them again, so the agent doesn't have to ask twice. A restart whose new sandbox never comes up still turns the services off, as before, so a conversation can't get stuck failing the same way on every message.
