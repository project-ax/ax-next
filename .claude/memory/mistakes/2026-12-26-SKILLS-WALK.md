# Mistakes: the walk on the test cluster (SKILLS-WALK, 2026-12-26)

| Date | Mistake | What to do instead |
|---|---|---|
| 2026-12-26 | "A changed skill takes effect in every open chat at its next message" was proven with scripted models, which open the skill because the script says so. A real model answered from the old steps in 5 of 6 chats. | What depends on a model choosing to look needs a count with a real model, several chats each, before and after. |
| 2026-12-26 | The first count after a change was invalid: the change had been refused (400, no `revision`), and the script went on. Later, 6 empty replies looked like 0 of 6: the test person had reached the daily spend limit. | Print the status of every step of a measurement, and treat an empty reply as no result, never as a wrong one. |
| 2026-12-26 | Two tests that start the real Claude binary passed here and failed on GitHub: its machines set `XDG_CONFIG_HOME`, and a login planted in the home isn't looked for then. | Strip `XDG_CONFIG_HOME` with the other variables (`real-sdk-env.ts`). To reproduce a failure that only CI has, set CI's variables here first. |
| 2026-12-26 | A tool's description grew past the 2,048 characters that the Claude CLI passes on, and its end was cut. The test that would say so ran against an old build of the package and passed. | Run `pnpm build` before another package's suite: tests read a workspace dependency from `dist`. A description has its own length check now. |
