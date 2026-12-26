---
'@ax/agents': minor
'@ax/agent-aisdk-runner': minor
'@ax/agent-claude-sdk-runner': minor
'@ax/agent-runner-core': minor
'@ax/channel-slack': minor
'@ax/channel-web': minor
'@ax/chat-orchestrator': minor
'@ax/cli': minor
'@ax/decisions': minor
'@ax/ipc-core': minor
'@ax/ipc-protocol': minor
'@ax/routines': minor
'@ax/skill-broker': minor
'@ax/skills': minor
'@ax/skills-parser': minor
'@ax/tool-policy': minor
'@ax/tool-skill-propose': minor
'@ax/validator-skill': minor
'@ax/preset-k8s': minor
'@ax/connectors': patch
'@ax/conversations': patch
'@ax/core': patch
'@ax/host-grants': patch
'@ax/llm-anthropic': patch
'@ax/routines-contract': patch
'@ax/sandbox-k8s': patch
'@ax/sandbox-subprocess': patch
'@ax/test-harness': patch
'@ax/tool-connector-propose': patch
'@ax/validator-identity': patch
---

Teach a skill once, and all your agents know it. Until now a skill lived on one
agent, and every other agent had to be taught again.

What you can do now:

- **Teach one in a chat.** Tell any agent how you like something done, and ask it to
  make a skill of it. You get a card with the steps to read, and can change them there.
  Nothing is saved until you press Save. From the next message on, every agent that
  works for you follows it, also in chats that are already open.
- **Find them in one place.** Skills is a page of its own in the sidebar, with your
  own skills and your team's. You can read and use all of them there, and edit, share or
  delete your own.
- **Share one with everyone.** An admin reads it first and says yes or no. If you change
  it later, everyone keeps the earlier version until an admin has said yes to the new one.
- **Pick one for a message.** The + beside the message box has Use a skill.
- **See what a reply used.** The line above it says so, and leads to the skill.
- **Get an idea now and then.** Once a week an agent that only you use looks back for
  work you repeat, and may suggest a skill for it on Today. There's a switch for that in
  the agent's settings, under Advanced.

What an agent does with them:

- It has the skills of the person it's working for, and the company's. If somebody else
  uses your agent, it works with their skills, not with yours.
- When it answers someone in Slack who can't use it, it has the company's skills and
  nothing private.
- A skill explains how to do something, and never gives an agent access to anything.
  Connectors are the agent's own, so one you remove stays removed.
- It can have a hundred skills and more. Until now they had to fit into 96 KiB together,
  or the chat didn't start.

For admins: the company's skills are under Settings → Skills. All of them work for every
agent, so there's nothing left to install, attach or approve per agent.

Existing skills and connectors move over by themselves, once, when the new release starts.
Whoever deploys it: read "Upgrading to shared skills" in `deploy/GKE.md` first. There's a
command that shows what the move will do, before it does it.
