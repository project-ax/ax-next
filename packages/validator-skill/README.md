# `@ax/validator-skill`

The safety scan for the text of a skill.

When an agent offers a skill (the `skill_propose` tool), or a person writes one,
`@ax/skills` hands the whole text to `skills:scan` before it stores anything. This plugin
answers with a verdict: `clean`, or `hit` plus a short reason and a category. On a hit, the
agent is told to reword its draft, and nobody sees a card for it. A person is warned, and
can save it anyway: it's their skill. When a skill is about to go to everyone, the admin who
decides is warned too.

## What it does

- Registers the `skills:scan` service.
- Scans the SKILL.md frontmatter, the body and every extra file's contents, all joined
  into one text, so an injection tucked into a helper script is caught too.
- **Layer 1** is a small set of regexes for the obvious signatures: instruction
  overrides ("ignore all previous instructions"), a secret headed somewhere it
  shouldn't go, and hidden or obfuscated text.
- **Layer 2** asks a fast model, but only when Layer 1 found nothing and
  `llm:call:anthropic` is loaded. A long skill goes to it in pieces, so it reads all of it.
- If the model is slow or broken, or time runs out, the verdict is still Layer 1's `clean`,
  but it comes with `incomplete: true`. "We found nothing" and "we didn't get to look" are
  different answers, and we'd rather not mix them up. It never blocks authoring.

## What it doesn't do

- It doesn't refuse anything itself. The verdict goes back to `@ax/skills`, which decides
  what a hit means.
- It isn't the security boundary. A skill is saved only when its person has read it and
  said yes, and it brings no reach of its own. The scan is defense in depth.
- It doesn't read the filesystem, open sockets or spawn processes.

It used to guard one more door: a veto on agent writes to Claude Agent SDK settings
files (`.claude/settings.json`, `CLAUDE.md` and friends) in the agent's git workspace.
That workspace is gone (TASK-995). Those files are now ordinary files in the agent's
home, and the runner never loads them as settings. See `SECURITY.md`.

See `SECURITY.md` for the threat model.
