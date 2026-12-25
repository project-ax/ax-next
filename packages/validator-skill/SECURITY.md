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
  goes in pieces that overlap a little. Six calls are out at most, for all scans together,
  and one that takes too long still counts until it ends, because the bus can't cancel it.
  We wait 8 s for a piece (`llmTimeoutMs`) and 20 s for a whole scan (`budgetMs`).
  After an error, a timeout or an answer we can't read, a `clean` verdict carries
  `incomplete: true`. After six of those in a row the scan stops, so a model that is down
  or asked too often is left alone.
- **What the model said about a piece is kept** (in memory, the last 5,000 answers, by the
  hash of the piece). So a scan of the same text goes on where the last one stopped, and
  nobody gets another answer by asking again. An answer that came too late counts too.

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
  to read it closely. That is no answer, so it asks again, after five minutes: an admin with
  a chat open looks every ten seconds, and each look used to be a whole new scan.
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
  model gets all of it, each piece once, and the scan stops after `budgetMs`, finished or not.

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
- **The model judges each piece alone.** An instruction that is split over two places far
  apart can look harmless in both, and pass. The rules see the whole text, but they only
  know the phrasings they know. The person who reads it sees both halves.
- **No model, or nobody gave it a key.** In the CLI preset there is no `llm:call:anthropic`,
  and in a Kubernetes install without an Anthropic key every call answers
  `no-anthropic-credential`. Then only Layer 1 runs. That is all the scan there is in such
  an install, so its answer isn't marked as incomplete, and nobody is told that we couldn't
  check. That error can't tell us whether there is no key or the credential store couldn't
  be read just then. If the model has read some of the same text, we take it for the second,
  and the answer is incomplete. If it hasn't, a short outage of that store looks like an
  install without a key.
- **A very long skill and a slow model** may not get done in 20 s. The answer is then
  incomplete, and says so. The next scan of that text does the rest.
- **What we keep is gone after a restart**, and each host has its own. Then the text is
  read once more.

## Security contact

If we find a hole, we'd rather hear about it from you than read about it on Hacker News.
Please email `vinay@canopyworks.com`.
