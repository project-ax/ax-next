---
"@ax/ipc-protocol": minor
"@ax/agent-claude-sdk-runner": patch
"@ax/agent-aisdk-runner": patch
"@ax/channel-web": patch
---

When AX turns down something the agent asked for (starting dev services past the limit, saving a memory note, changing how the agent describes itself, asking for a connector), that step now reads "didn't finish" instead of looking like it worked. If it was the only step in a reply, the collapsed line says so too: "Restarting with dev services — didn't finish". The agent gets the refusal marked as a failed step, with the same explanation as before, so it can tell you what happened.
