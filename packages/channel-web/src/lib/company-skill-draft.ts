/**
 * What an admin has on the page while they write a company skill, and how it becomes the SKILL.md that a save sends.
 *
 * A manifest can hold more than the page has fields for: a license, a number written `1.0`. So the fields always go into
 * the text they were read from. While none of them changes, that is the text to the letter. Once one does, it is written
 * out afresh: every line of the rest is still there with its value as it was written, but YAML comments are gone, and so
 * are quotes that nobody needs.
 *
 * SECURITY: a save replaces the whole skill. So once somebody else has saved it too, `onTopOf` makes sure that whatever
 * this one would replace is among the things that `compare` shows.
 */
import type { BundleFile, CompanySkill, ShareComparison, ShareFile } from '@ax/skills';
// The browser-safe half of @ax/skills: it reads and writes manifests, and brings in neither the database nor node.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { editSkillManifest, parseSkillManifest, splitSkillMd, titleOf, type ManifestCode } from '@ax/skills/manifest';
import type { FileTexts } from './file-texts';

export interface Draft {
  title: string;
  description: string;
  steps: string;
  /** The ids of the connectors it names. */
  connectors: readonly string[];
  files: readonly BundleFile[];
  /** The manifest these were read from. */
  manifestYaml: string;
  /** The whole SKILL.md, while that is what they edit instead of the fields. */
  raw: string | null;
}

const NOTHING = '{}\n';
export const NEW_SKILL: Draft = { title: '', description: '', steps: '', connectors: [], files: [], manifestYaml: NOTHING, raw: null };

/** With the new line that comes before the second fence. A skill is stored without it. */
const ended = (manifestYaml: string) => (manifestYaml.endsWith('\n') ? manifestYaml : `${manifestYaml}\n`);
const fenced = (manifestYaml: string, steps: string) => `---\n${ended(manifestYaml)}---\n${steps}`;

/** The SKILL.md that everyone has now, to the letter. */
export const storedText = (skill: CompanySkill): string => fenced(skill.manifestYaml, skill.bodyMd);

/** Whether agents can use it. An older version of AX may have stored one that can't be read any more. */
export const isReadable = (skill: CompanySkill): boolean => parseSkillManifest(skill.manifestYaml).ok;

export function draftOf(skill: CompanySkill): Draft {
  const { title, description, bodyMd: steps, connectors, files } = skill;
  return { title, description, steps, connectors, files, manifestYaml: isReadable(skill) ? ended(skill.manifestYaml) : NOTHING, raw: null };
}

/** The SKILL.md to save. `id` is the skill's. A new one has none, and gets one from its name. */
export function skillMdOf(draft: Draft, id: string | null): string {
  return draft.raw ?? fenced(manifestOf(draft, id), draft.steps);
}

/** The manifest it was read from, with the fields in it. */
function manifestOf(draft: Draft, id: string | null): string {
  const title = draft.title.trim();
  // A skill from before they had names is called what its id says. It isn't given that as a name by a save of something else.
  const isNamed = id === null || title !== titleOf({ id }) || saysTitle(draft.manifestYaml);
  return editSkillManifest(draft.manifestYaml, {
    ...(id === null ? {} : { name: id }),
    ...(isNamed ? { title } : {}),
    description: draft.description.trim(),
    connectors: draft.connectors,
  });
}

/**
 * Whether the fields are only what we could make out of a skill that can't be read. We can't tell which connectors that
 * one names, so there is no field for them then.
 */
export const isGuess = (draft: Draft, skill: CompanySkill | null): boolean =>
  skill !== null && !isReadable(skill) && draft.manifestYaml === NOTHING;

/**
 * The raw text of what is on the page. Where the fields are a guess it is what is stored, with the lines they typed in
 * it: nothing that is stored is lost, and nothing that was typed.
 */
export function rawTextOf(draft: Draft, skill: CompanySkill | null, id: string | null): string {
  if (skill === null || !isGuess(draft, skill)) return skillMdOf(draft, id);
  // The purpose first: it is what most often can't be read, and the line of the name may stand after it.
  const manifestYaml = (['description', 'title'] as const).reduce((stored, key) => {
    const typed = draft[key].trim();
    return typed === '' || typed === skill[key] ? stored : withLine(stored, key, typed);
  }, skill.manifestYaml);
  return fenced(manifestYaml, draft.steps);
}

/** What stands after a key when all of it is on that line, without a comment. */
const ONE_LINE = /^(?:[ \t]+(?:"[^"\\\r]*"[ \t]*|'[^'\r]*'[ \t]*|[^\s"'#&*!|>%@`[{][^#\r]*)?)?\r?$/;

/**
 * A manifest with this line in it, and every other line as it was. It takes the place of the one that is there. When we
 * can't be sure of that one, it goes to the end, and whoever reads the text sees both.
 */
function withLine(manifestYaml: string, key: string, value: string): string {
  // Quoted, so that nothing in it means anything.
  const line = `${key}: ${JSON.stringify(value)}`;
  const lines = manifestYaml.split('\n');
  const starts = new RegExp(`^${key}[ \\t]*:`);
  const at = lines.findIndex((l) => starts.test(l));
  const old = lines[at];
  const isSure =
    old !== undefined &&
    lines.filter((l) => starts.test(l)).length === 1 &&
    ONE_LINE.test(old.replace(starts, '')) &&
    // The next one doesn't go on with it.
    !/^[\s-]/.test(lines.slice(at + 1).find((l) => l.trim() !== '') ?? '') &&
    // Nor is it in the middle of something: what comes before it can be read without it.
    canFollow(lines.slice(0, at));
  if (!isSure) return `${ended(manifestYaml)}${line}\n`;
  lines[at] = old.endsWith('\r') ? `${line}\r` : line;
  return lines.join('\n');
}

/** Whether a line after these is one of the manifest's own. */
function canFollow(lines: readonly string[]): boolean {
  // With a line of ours on top, words or a list can't be read either.
  const read = parseSkillManifest(['"": 0', ...lines].join('\n'));
  return read.ok || read.code !== 'invalid-yaml';
}

function saysTitle(manifestYaml: string): boolean {
  const parsed = parseSkillManifest(manifestYaml);
  return parsed.ok && (parsed.value.title !== undefined || 'title' in parsed.value.extra);
}

/** Its files as a save sends them. */
export const filesOf = (draft: Draft): BundleFile[] =>
  draft.files.map(({ path, contents }) => ({ path: path.trim(), contents })).sort((a, b) => (a.path < b.path ? -1 : 1));

/** Whether a save of either one would leave the same skill. */
export function writesTheSame(a: Draft, b: Draft, id: string | null): boolean {
  return skillMdOf(a, id) === skillMdOf(b, id) && JSON.stringify(filesOf(a)) === JSON.stringify(filesOf(b));
}

/** Why raw text can't be read as fields. */
export type RawProblem = ManifestCode | 'no-fence' | 'bad-link' | 'doubled';

/** The fields again, from the raw text, or why it can't be read. */
export function withFields(draft: Draft, id: string | null): Draft | RawProblem {
  const split = splitSkillMd(draft.raw ?? '');
  if (split === null) return 'no-fence';
  const { bodyMd: steps } = split;
  const manifestYaml = ended(split.manifestYaml);
  const asIs = parseSkillManifest(manifestYaml);
  // A new skill needs no id in there, and `skillMdOf` puts back the one that a skill has.
  const parsed = asIs.ok || asIs.code !== 'invalid-name' ? asIs : parseSkillManifest(editSkillManifest(manifestYaml, { name: 'new' }));
  if (!parsed.ok) {
    if (parsed.code === 'invalid-manifest' && /^sourceUrl\s*:/m.test(manifestYaml)) return 'bad-link';
    return parsed.message.startsWith('duplicated mapping key') ? 'doubled' : parsed.code;
  }
  const { title, extra, description, connectors } = parsed.value;
  // One that won't do stays in its field, to be put right there.
  const written = title ?? (typeof extra['title'] === 'string' ? extra['title'] : undefined);
  const known = id ?? (asIs.ok ? asIs.value.id : null);
  return { ...draft, title: written ?? (known === null ? '' : titleOf({ id: known })), description, connectors, steps, manifestYaml, raw: null };
}

/** The fields, also while the raw text is there instead. Null when that can't be read. */
export function fieldsOf(draft: Draft, id: string | null): Draft | null {
  const fields = draft.raw === null ? draft : withFields(draft, id);
  return typeof fields === 'string' ? null : fields;
}

/** Whether everyone has exactly this already. */
export const isWhatEveryoneHas = (draft: Draft, skill: CompanySkill): boolean =>
  isReadable(skill) && writesTheSame(draft, draftOf(skill), skill.id);

/**
 * The draft of a skill that was `opened`, to go on top of the version somebody else has saved since. What the page has
 * no field for comes from theirs, unless this one changed some of that too, in the raw text, or theirs can't be read.
 */
export function onTopOf(theirs: CompanySkill, draft: Draft, opened: CompanySkill): Draft {
  const isTheRestTouched = draft.raw !== null || draft.manifestYaml !== draftOf(opened).manifestYaml;
  if (isTheRestTouched || !isReadable(theirs)) return draft;
  const { manifestYaml, connectors } = draftOf(theirs);
  return { ...draft, manifestYaml, ...(isGuess(draft, opened) ? { connectors } : {}) };
}

/** Whether a save of this one loses some of the manifest it goes on top of: a comment, or how something was written. */
function losesSome(draft: Draft, id: string): boolean {
  if (manifestOf(draft, id) === draft.manifestYaml) return false;
  const read = parseSkillManifest(draft.manifestYaml);
  if (!read.ok) return true;
  // Written afresh, with nothing changed.
  const { description } = read.value;
  const afresh = editSkillManifest(editSkillManifest(draft.manifestYaml, { description: `${description}.` }), { description });
  return afresh !== draft.manifestYaml;
}

const byPath = (files: readonly BundleFile[]) => new Map(files.map((f) => [f.path, f.contents]));

/**
 * The draft next to what everyone has now, as an admin compares two versions on Today. Where they differ in something the
 * page has no field for, a comment too, it is the whole text of both.
 */
export function compare(
  draft: Draft,
  theirs: CompanySkill,
  nameOf: (connectorId: string) => string,
): { comparison: ShareComparison; texts: FileTexts } {
  const isWhole =
    draft.raw !== null || !isReadable(theirs) || draft.manifestYaml !== draftOf(theirs).manifestYaml || losesSome(draft, theirs.id);
  // What is said above the two. Of raw text it is what we can tell.
  const { title, description } = fieldsOf(draft, theirs.id) ?? theirs;
  // Two connectors can have one name.
  const connectors = [...new Set([...draft.connectors, ...theirs.connectors])];
  const isClear = (connector: string) => !connectors.some((other) => other !== connector && nameOf(other) === nameOf(connector));
  const named = (connector: string) => (isClear(connector) ? nameOf(connector) : `${nameOf(connector)} (${connector})`);
  const files = byPath(filesOf(draft));
  const replaces = byPath(theirs.files);
  const changes = [...new Set([...files.keys(), ...replaces.keys()])].sort().map((path): ShareFile => {
    const change = !files.has(path) ? 'removed' : !replaces.has(path) ? 'new' : files.get(path) === replaces.get(path) ? 'same' : 'changed';
    return { path, change };
  });
  return {
    comparison: {
      title: title.trim(),
      description: description.trim(),
      steps: isWhole ? skillMdOf(draft, theirs.id) : draft.steps,
      files: changes,
      worksWith: isWhole ? [] : draft.connectors.map(named),
      replacesTitle: theirs.title,
      replacesDescription: theirs.description,
      replacesSteps: isWhole ? storedText(theirs) : theirs.bodyMd,
      replacesWorksWith: isWhole ? [] : theirs.connectors.map(named),
      replacesVersion: theirs.revision ?? null,
    },
    texts: { files, replaces, compares: true, failed: null, outdated: false, load: () => {} },
  };
}
