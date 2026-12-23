---
'@ax/chat-orchestrator': patch
'@ax/core': patch
---

When a conversation's dev services get turned off without the agent asking (the connector that offered them is gone, the agent already has as many conversations running services as it's allowed, its connectors couldn't be read twice in a row, or the services couldn't be set up), the agent now hears why, so it can tell you instead of acting as if they're still running. When we keep them through a single failed read, it hears that too, and that the next message tries them again. Its notes no longer say a sandbox runs "without services" when some of its connectors' services run all the time. And the two errors for dev services that can't be set up now say what happened and what to do next, instead of "The agent stopped unexpectedly."
