# Decisions: what the walk on the test cluster changed (SKILLS-WALK, 2026-12-26)

| Date | Decision | Why |
|---|---|---|
| 2026-12-26 | "Open this skill again next time" stands above the steps of every skill, in the agent's copy (`told-steps.ts`), and not only in the system prompt. | A new sandbox has the new text at the next message, but the old steps are still in the chat. With Haiku, 1 of 6 chats followed a changed skill, and a system-prompt note alone left it at 1 of 6. The same request beside the steps: 6 of 6. Grok did it with the note alone. |
| 2026-12-26 | `skill.list` carries the ids of the connectors a skill works with, and the agent reads them above the steps. On an outsider's turn the list has none. | The agent never knew which connector a skill needs, so it did that part another way (`curl`) and the person was asked about a web address, not about the connector. This is information, not access: `request_connector` still needs the person's yes. |
| 2026-12-26 | Only connectors that this person can see are named (`connectors:list`), and none when that can't be read. | A skill keeps naming a connector after it was deleted. The agent would ask for it, be told that it doesn't exist, and not do that part another way: a skill that worked before would stop. |
| 2026-12-26 | Our lines come off a draft only when they are just as we wrote them. A changed one is refused, with the reason. | An agent that was asked to use one more connector wrote it into our line, and it would have gone without a word. |
| 2026-12-26 | Ids that don't look like a connector's id are left out of that line, and it has at most 20. | People write a skill's manifest, and the line is in our words. |
| 2026-12-26 | `agent:is-listening` is true from the start of `agent:invoke`, before there is a sandbox, and false for a sandbox that is being closed. | A decision that is answered in between has to wait for the next sandbox. Otherwise the host makes the call and the agent makes it again. |
