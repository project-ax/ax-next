import { dumpAsWritten, loadAsWritten, WrittenNumber } from './as-written.js';

/**
 * The manifest keys an agent gets. An allow-list, because an agent CLI acts on
 * its keys as soon as the skill is opened, and nobody is asked: `hooks` runs shell
 * commands, `allowed-tools` lets the skill skip the CLI's own checks, `context`
 * starts another agent, `model` picks the model. A list of the bad ones would miss
 * whatever the next CLI adds, and any key we haven't heard of.
 *
 * Before adding one, check what every runner does with it.
 */
const DELIVERED_KEYS = ['name', 'title', 'description', 'version'];

/**
 * The text of a SKILL.md an agent will read: `DELIVERED_KEYS` between `---`
 * fences, then the body. Every SKILL.md we send to a sandbox is made here. People
 * see the manifest as it is stored, so this is not for them.
 *
 * The fences are easy to get wrong too. The agent CLI ends the manifest at the
 * first `---` ANYWHERE, not only at the start of a line. With `Meeting notes ---
 * short` as a description, the rest of the description became the start of the
 * body: instructions the model follows. So nothing between the fences ever
 * contains `---`.
 */
export function buildSkillMd(manifestYaml: string, bodyMd: string): string {
  const manifest = dumpAsWritten(deliveredKeys(manifestYaml), {
    forceQuotes: true,
    quotingType: '"',
    lineWidth: -1,
  });
  // Every `--` is inside double quotes, where `\u002d` is a dash. A number has none.
  return `---\n${manifest.replace(/--/g, '-\\u002d')}---\n${bodyMd}`;
}

function deliveredKeys(manifestYaml: string): Record<string, string | WrittenNumber> {
  let doc: unknown;
  try {
    doc = loadAsWritten(manifestYaml);
  } catch {
    // We check a manifest before storing it, so this one was broken some other
    // way. The CLI repairs some YAML that we can't read, so it gets none of it.
    return {};
  }
  if (typeof doc !== 'object' || doc === null) return {};
  const delivered: Record<string, string | WrittenNumber> = {};
  for (const key of DELIVERED_KEYS) {
    const value = (doc as Record<string, unknown>)[key];
    if (typeof value === 'string' || value instanceof WrittenNumber) delivered[key] = value;
  }
  return delivered;
}
