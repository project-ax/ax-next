---
'@ax/chat-orchestrator': patch
---

When an agent restarts its sandbox to start dev services, the time the new sandbox takes to come up no longer counts against the turn limit. A big stack can take several minutes to start, and the turn used to time out the moment its services were ready. Now the agent picks up with the time it had left. Messages waiting behind the restart get the same deal, and a message the agent had already answered no longer shows a timeout while the services start.
