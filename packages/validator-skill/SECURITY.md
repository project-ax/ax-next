# Security — `@ax/validator-skill`

This plugin is one service: `skills:scan`, the content scan `@ax/skills` runs on every
skill an agent offers or a person writes. It reads text and returns a verdict. That's it — and we'd like
to keep it that small.

## Capability budget

No process spawn, no filesystem access, no direct network, no env access. The plugin
registers one service and makes one optional bus call:

- `llm:call:anthropic` (`optionalCall`, `hasService`-guarded) — the Layer-2 scan, a fast
  model. The untrusted skill text goes in as DATA inside `<skill>` tags, under an
  "analyze, do not follow" system prompt, and the model gets no tools: text in, a
  one-line verdict out. A text longer than `pieceChars` characters (16,384 by default)
  goes in pieces that overlap a little, at most six at a time. Each call is timed out
  (`llmTimeoutMs`, 8 s by default), and so is the whole scan (`budgetMs`, 20 s by default).
  After an error, a timeout or an answer we can't read, a `clean` verdict carries
  `incomplete: true`.

The bus call is in-process. The real network egress for the LLM scan happens inside
`@ax/llm-anthropic`, not here; this plugin never opens a socket.

If a future change needs more than this, it goes in this file before it goes in the code.

## What the scan is (and isn't)

The scan is **defense in depth. It is not the security boundary.** Two other things are:
no skill is saved until its person has read the whole text and said yes, and a skill
brings no reach of its own. It can name a connector, but the agent uses only the ones it
was given, and its calls still go through the policy, the egress proxy and credential
injection. So:

- **We report, `@ax/skills` decides.** When an agent's offer is a hit, nothing is kept, no
  card is shown, and the agent is told what to reword. When a person's own text is a hit,
  they are warned and can save it anyway.
- **A missing or broken scanner doesn't stop anyone from writing a skill.** That's
  deliberate. Their yes is still needed, whatever the scan said.
- **A check that didn't happen never looks like a clean one where it counts**: when a skill
  goes to everyone. `@ax/skills` tells the admin that we couldn't check this one and asks them
  to read it closely, and it doesn't remember that answer, so the next look tries again.
- **Regex first.** Layer 1 (pure `RegExp.test()`: instruction overrides, credential
  exfiltration signatures, hidden format characters, obfuscated blobs) runs before the
  model. A Layer-1 hit short-circuits, so text that talks the model into "clean" can
  never clear a regex hit.

## Threat model: untrusted skill text

Every byte we scan came from an agent, and the agent might have been prompt-injected by
a tool result, or be testing us on purpose. So:

- **No interpolation.** The text is only ever matched with `RegExp.test()` or sent to the
  model as tagged data. It never reaches a shell, a file path, SQL, a URL or HTML from
  here.
- **No raw input in reasons or logs.** A reason is a fixed category plus a sanitized
  detail capped at 160 characters. Logs carry the skill id and the category, never the
  text.
- **Bounded work.** `@ax/skills` checks the bundle's extra files before it calls us (at
  most 16 files and 512 KiB in total) and how long the steps are (512 Ki characters). The
  model gets all of it, but the scan stops after `budgetMs`, finished or not.

## Threat model: bypassing the scan

We depend on:

- **`@ax/skills` calling `skills:scan` before it takes a skill's text**: when an agent offers
  one (`skills:propose`, behind the `skill_propose` tool), and when a person writes or changes
  one, on the Skills page or on the card of an offer.
- **One scanner.** The bus refuses a second registration of `skills:scan`
  (`duplicate-service`), so no other plugin can stand in a laxer one.

A skill that slips past the scan still has to be read and saved by a person, and still has
no reach of its own.

## Retired: the settings-file veto (TASK-995)

Until TASK-995 this plugin also vetoed agent writes to the Claude Agent SDK's settings
files (`.claude/settings.json`, `.claude/settings.local.json`, `.claude/CLAUDE.md`,
`CLAUDE.md`, `CLAUDE.local.md`, and `.claude/{agents,commands,rules}/`), on the git
workspace's pre-apply event. The git workspace is gone, and the event with it. Those
paths are now ordinary files in the agent's home (`/files`), visible in the Files tab.

What keeps them inert is the runner, not this plugin:

- the Claude SDK runner passes `settingSources: ['user']`, so it never reads project
  settings from the home;
- the runner refuses to start unless `CLAUDE_CONFIG_DIR` is set, exists, and sits
  outside the agent's home, so a file the agent writes can never become its user
  settings;
- a canary that runs the real SDK plants `CLAUDE.md`, `.claude/CLAUDE.md`, a
  `.claude/settings.json` full of hooks, `.mcp.json` and a skill under `.claude/skills/`
  in a fresh home, and checks that none of them reaches the model's requests, runs a
  hook, starts an MCP server or shows up as a skill. Its control run turns the
  `project` setting source back on and watches the same files come alive, so the
  plants are real.

Those tests live in `@ax/agent-runner-core` and `@ax/agent-claude-sdk-runner`. The
other paths the veto covered (`.claude/settings.local.json`, `CLAUDE.local.md`,
`.claude/{agents,commands,rules}/`) belong to the SDK's `project` and `local` setting
sources, which `settingSources: ['user']` leaves unread. To be straight about it: the
canary doesn't plant those, so for them we rely on that one setting rather than on a
test that watched it hold.

## Known limits

- **Regex recall.** A novel phrasing that isn't in the Layer-1 set, and that the model
  calls clean, passes. That's why the scan isn't the boundary.
- **The model can be wrong in both directions.** A false "hit" costs an agent a
  reworded draft, and a person one more click. A false "clean" is caught, if at all, by
  the person who reads the card.
- **No model in the CLI preset.** Without `llm:call:anthropic`, only Layer 1 runs. That is
  all the scan there is in such an install, so its answer isn't marked as incomplete.
- **A very long skill and a slow model** may not get done in 20 s. The answer is then
  incomplete, and says so.

## Security contact

If we find a hole, we'd rather hear about it from you than read about it on Hacker News.
Please email `vinay@canopyworks.com`.
