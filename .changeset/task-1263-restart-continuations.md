---
'@ax/chat-orchestrator': patch
'@ax/decisions': patch
---

When an agent restarts its sandbox to start dev services, a reply someone is waiting on no longer spins forever just because it can't follow the restart. If the turn ran out of time (or its sandbox died) right as it was handing over, the messages and decision replies it had picked up now end with that same error instead of hanging. And a reply to a decision you answered while the agent was busy, still sitting in the old sandbox, now ends with an error once that sandbox is shut off, instead of spinning. Nothing you decided is undone: a call you approved either already happened, or stays approved for the agent's next try.
