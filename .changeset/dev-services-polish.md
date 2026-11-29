---
'@ax/chat-orchestrator': patch
'@ax/channel-web': patch
---

Two small fixes from the dev-services walk. A connector's notes now tell the agent which dev services it has and where each one listens, so the agent stops poking around the sandbox looking for them. And an agent's settings no longer list the two dev-services tools under "Other tools": AX turns those on by itself when an agent has services, so there was nothing to pick.
