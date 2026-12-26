// ---------------------------------------------------------------------------
// A skill's steps are text, not a template.
//
// As the Claude CLI opens a skill, it fills in what it takes for placeholders
// (2.1.119): `$0`, `$50`, `$ARGUMENTS`, `$ARGUMENTS[0]`, `${CLAUDE_SKILL_DIR}`,
// `${CLAUDE_SESSION_ID}`, and a command after `!`. So "over $50 needs a yes from
// Dana" reached the model as "over  needs a yes from Dana", and it offered that as
// the new text when somebody asked it to change the skill.
//
// There is no switch for it, so the Claude runner puts U+2060 WORD JOINER inside
// each of them (its `skill-text.ts`). Nobody sees it, and a line doesn't break at
// it. An agent that copies the steps into a draft copies it along, so the executor
// that reads a draft takes it out again, on both runners: a skill is never stored
// with one, and a person is never asked about a character we put there.
//
// A little more is broken up than this CLI replaces (`$50k`, `!` before any
// backtick), so that a CLI that takes more stays harmless.
//
// Known cost: an agent that copies `awk '{ print $1 }'` from the steps into a
// command may copy the joiner too, and that command fails. So does one with
// `${CLAUDE_SKILL_DIR}` copied from them, which now stays as it is written: the CLI
// names the skill's folder in the first line it gives the model, so an agent can
// still find it. The AI SDK runner never filled that one in.
// `skill-text-real-sdk.e2e.test.ts` in the Claude runner holds this against the real CLI.
// ---------------------------------------------------------------------------

const JOINER = '\u2060';

/** The text with a joiner in everything the Claude CLI would replace. */
export function breakUpPlaceholders(text: string): string {
  return text.replace(/\$(?=\d|ARGUMENTS|\{CLAUDE_)|!(?=`)|```(?=!)/g, (start) => start + JOINER);
}

/** The text without the joiners of {@link breakUpPlaceholders}. Any other hidden character stays, for whoever checks the text. */
export function mendPlaceholders(text: string): string {
  return text.replace(/([$!]|```)\u2060/g, '$1');
}
