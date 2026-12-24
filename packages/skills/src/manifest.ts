// Pure SKILL.md reading and editing, re-exported on the browser-safe subpath:
// the company skill editor (channel-web's `SkillForm`) checks and edits a manifest
// with what the server uses, and `splitSkillMd` slices the frontmatter fence so it
// doesn't re-implement the regex.
export { parseSkillManifest, editSkillManifest, splitSkillMd } from '@ax/skills-parser';
export type { ManifestCode, ParsedManifest, ParseResult } from '@ax/skills-parser';
