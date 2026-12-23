---
'@ax/chat-orchestrator': patch
---

A brief hiccup reading an agent's connectors no longer restarts its running sandbox, or cuts off a reply that's still in progress. The sandbox carries on with the connectors it started with, and the next message checks them again. If they still can't be read then, we restart the sandbox anyway, even if a reply is still running in it: we'd rather pay for a cold start than let a sandbox run for more than one turn on connector settings we can't check.
