---
'@ax/chat-orchestrator': minor
---

When an agent restarts its sandbox to start dev services and the restart fails, an approval's reply that was folded into that turn now stops spinning too. It gets the same error the turn got. Only replies the host itself woke in that same conversation are told, because the list of folded replies comes from the sandbox and we don't take its word for it. The orchestrator now listens to `chat:resume` (it only observes, it never refuses) to know which replies those are.
