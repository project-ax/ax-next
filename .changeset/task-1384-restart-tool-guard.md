---
'@ax/chat-orchestrator': patch
---

When an agent restarts its sandbox to start dev services, the old sandbox now stops running tools the moment the restart is accepted. Before, an agent could keep working in the sandbox that was about to be replaced, read its old services, and tell you that's what the new ones said. Now any tool it tries there is turned down with a plain note, and the agent picks up in the new sandbox, where we tell it what's actually running. If it hadn't saved some work before restarting, that work stays behind with the old sandbox, and the note asks it to tell you so. Turning services off, or pressing Stop, still works and keeps the old sandbox going as before.
