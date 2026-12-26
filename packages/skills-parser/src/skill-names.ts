import { humanizeId } from '@ax/core/humanize';
import { firstHiddenCharacter } from '@ax/core/surface-text';

/** The longest name people see for a skill, in UTF-16 code units, like every other length here. */
export const SKILL_TITLE_MAX = 60;

/** The longest description a skill is saved with. */
export const SKILL_DESCRIPTION_MAX = 240;

/** The longest skill id (`NAME_RE` in manifest.ts). */
const SKILL_ID_MAX = 64;

/**
 * Ids no skill may have: every name the pinned Claude CLI (2.1.119) answers to
 * in the runner's configuration, which is the model's skill listing, plus
 * `system/init`'s `skills` and `slash_commands`, measured with no AX skill
 * installed. A skill with one of these names never runs, because the CLI
 * resolves the name to its own command first.
 *
 * `bundled-skills-real-sdk.e2e.test.ts` in @ax/agent-claude-sdk-runner (DRIFT)
 * checks this list against the real CLI, so update it here on a CLI bump.
 */
export const RESERVED_SKILL_IDS: ReadonlySet<string> = new Set([
  'batch', 'clear', 'compact', 'context', 'debug', 'fewer-permission-prompts',
  'heapdump', 'init', 'insights', 'keybindings-help', 'review',
  'security-review', 'simplify', 'team-onboarding', 'update-config', 'usage',
]);

/**
 * Whether a value will do as a skill's title: text of 1 to 60 characters once
 * trimmed, on one line, with no control or hidden characters.
 */
export function isUsableTitle(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const title = value.trim();
  if (title.length === 0 || title.length > SKILL_TITLE_MAX) return false;
  return !/[\t\n\r]/.test(title) && firstHiddenCharacter(title) === null;
}

/** What people call a skill: its title, else its id in words (`weekly-report` → "Weekly report"). */
export function titleOf(manifest: { id: string; title?: string }): string {
  return manifest.title ?? humanizeId(manifest.id).slice(0, SKILL_TITLE_MAX).trimEnd();
}

/**
 * A skill's name, to stand between “ and ” in a sentence of ours. It is somebody else's words: with such marks in it, or
 * marks that look like them, it could end the quote and go on as if we said it, so those become single ones. One that
 * can be either opens at the start of a word.
 */
export function titleInQuotes(title: string): string {
  return title
    .replace(/[“„‟〝]/g, '‘')
    .replace(/(^|[\s([{])["″＂]/g, '$1‘')
    .replace(/[”〞〟"″＂]/g, '’');
}

/** `id` with `suffix` on the end, shortening `id` when the two don't fit in an id together. */
export function suffixedSkillId(id: string, suffix: string): string {
  return id.slice(0, SKILL_ID_MAX - suffix.length).replace(/-+$/, '') + suffix;
}

/** `title` as an id, before anything is done about clashes. '' when it has no Latin letters. */
function slugOf(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    // An id starts with a letter. `ax` and `cx` go even on their own, because a
    // number after them would make the prefix.
    .replace(/^(?:(?:ax|cx)(?=-|$)|[^a-z])+/, '');
  return suffixedSkillId(slug, '');
}

/** Whether a title is one of the {@link RESERVED_SKILL_IDS} and nothing more: "Review", but not "Contract review". */
export function isReservedTitle(title: string): boolean {
  return RESERVED_SKILL_IDS.has(slugOf(title));
}

/**
 * A free id for a skill called `title`. It avoids `taken`, the reserved names,
 * and the `ax-` and `cx-` prefixes, which belong to AX's built-in skills and to
 * connectors in the sandbox's skills folder. A title with no Latin letters
 * gives `skill`.
 */
export function skillIdFromTitle(title: string, taken: ReadonlySet<string>): string {
  const base = slugOf(title) || 'skill';
  let id = base;
  for (let n = 2; taken.has(id) || RESERVED_SKILL_IDS.has(id); n++) id = suffixedSkillId(base, `-${n}`);
  return id;
}
