/**
 * What an admin has on the page while they write a company skill, and how it becomes the SKILL.md that a save sends.
 *
 * A manifest can hold more than the page has fields for: a license, a number written `1.0`. So the fields always go into
 * the text they were read from, and the rest of it stays as it is, to the letter.
 *
 * SECURITY: a save replaces the whole skill. So once somebody else has saved it too, `onTopOf` makes sure that whatever
 * this one would replace is among the things that `compare` shows.
 */
import type { BundleFile, CompanySkill, ShareComparison, ShareFile } from '@ax/skills';
// The browser-safe half of @ax/skills: it reads and writes manifests, and brings in neither the database nor node.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { editSkillManifest, parseSkillManifest, splitSkillMd, titleOf } from '@ax/skills/manifest';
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
  if (draft.raw !== null) return draft.raw;
  const title = draft.title.trim();
  // A skill from before they had names is called what its id says. It isn't given that as a name by a save of something else.
  const isNamed = id === null || title !== titleOf({ id }) || saysTitle(draft.manifestYaml);
  const changes = {
    ...(id === null ? {} : { name: id }),
    ...(isNamed ? { title } : {}),
    description: draft.description.trim(),
    connectors: draft.connectors,
  };
  return fenced(editSkillManifest(draft.manifestYaml, changes), draft.steps);
}

/**
 * The raw text of what is on the page. For a skill that can't be read the fields are only what we could make out, so
 * there it is what is stored, with what they typed in it.
 */
export function rawTextOf(draft: Draft, skill: CompanySkill | null, id: string | null): string {
  if (skill === null || isReadable(skill) || draft.manifestYaml !== NOTHING) return skillMdOf(draft, id);
  return fenced(withTyped(skill, draft), draft.steps);
}

function withTyped(skill: CompanySkill, { title, description, connectors }: Draft): string {
  const read = parseSkillManifest(skill.manifestYaml);
  const isList = read.ok || (read.code !== 'invalid-yaml' && read.code !== 'invalid-manifest');
  // Without lines to put them in, the steps are all that can go along.
  if (!isList) return skill.manifestYaml;
  return editSkillManifest(skill.manifestYaml, {
    ...(title.trim() === skill.title ? {} : { title: title.trim() }),
    ...(description.trim() === skill.description ? {} : { description: description.trim() }),
    ...(JSON.stringify(connectors) === JSON.stringify(skill.connectors) ? {} : { connectors }),
  });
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

/** The fields again, from the raw text. Null when it can't be read. */
export function withFields(draft: Draft, id: string | null): Draft | null {
  const split = splitSkillMd(draft.raw ?? '');
  if (split === null) return null;
  const { bodyMd: steps } = split;
  const manifestYaml = ended(split.manifestYaml);
  const asIs = parseSkillManifest(manifestYaml);
  // A new skill needs no id in there, and `skillMdOf` puts back the one that a skill has.
  const parsed = asIs.ok ? asIs : named(manifestYaml);
  if (parsed === null || !parsed.ok) return null;
  const { title, extra, description, connectors } = parsed.value;
  // One that won't do stays in its field, to be put right there.
  const written = title ?? (typeof extra['title'] === 'string' ? extra['title'] : undefined);
  const known = id ?? (asIs.ok ? asIs.value.id : null);
  return { ...draft, title: written ?? (known === null ? '' : titleOf({ id: known })), description, connectors, steps, manifestYaml, raw: null };
}

/** The fields, also while the raw text is there instead. Null when that can't be read. */
export const fieldsOf = (draft: Draft, id: string | null): Draft | null => (draft.raw === null ? draft : withFields(draft, id));

function named(manifestYaml: string) {
  try {
    return parseSkillManifest(editSkillManifest(manifestYaml, { name: 'new' }));
  } catch {
    return null;
  }
}

/** Whether everyone has exactly this already. */
export const isWhatEveryoneHas = (draft: Draft, skill: CompanySkill): boolean =>
  isReadable(skill) && writesTheSame(draft, draftOf(skill), skill.id);

/**
 * The draft of a skill that was `opened`, to go on top of the version somebody else has saved since. What the page has
 * no field for comes from theirs, unless this one changed some of that too, in the raw text.
 */
export function onTopOf(theirs: CompanySkill, draft: Draft, opened: CompanySkill): Draft {
  const isTheRestTouched = draft.raw !== null || draft.manifestYaml !== draftOf(opened).manifestYaml;
  return isTheRestTouched ? draft : { ...draft, manifestYaml: draftOf(theirs).manifestYaml };
}

const byPath = (files: readonly BundleFile[]) => new Map(files.map((f) => [f.path, f.contents]));

/**
 * The draft next to what everyone has now, as an admin compares two versions on Today. Where they differ in something the
 * page has no field for, it is the whole text of both.
 */
export function compare(
  draft: Draft,
  theirs: CompanySkill,
  nameOf: (connectorId: string) => string,
): { comparison: ShareComparison; texts: FileTexts } {
  const isWhole = draft.raw !== null || !isReadable(theirs) || draft.manifestYaml !== draftOf(theirs).manifestYaml;
  // What is said above the two. Of raw text it is what we can tell.
  const { title, description } = fieldsOf(draft, theirs.id) ?? theirs;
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
      worksWith: isWhole ? [] : draft.connectors.map(nameOf),
      replacesTitle: theirs.title,
      replacesDescription: theirs.description,
      replacesSteps: isWhole ? storedText(theirs) : theirs.bodyMd,
      replacesWorksWith: isWhole ? [] : theirs.connectors.map(nameOf),
      replacesVersion: theirs.revision ?? null,
    },
    texts: { files, replaces, compares: true, failed: null, outdated: false, load: () => {} },
  };
}
