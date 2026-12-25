// Pure SKILL.md reading and editing, re-exported on the browser-safe subpath:
// the company skill editor (channel-web's `company-skill-draft.ts`) reads and edits a manifest
// with what the server uses, and `splitSkillMd` slices the frontmatter fence so it
// doesn't re-implement the regex.
export { parseSkillManifest, editSkillManifest, splitSkillMd, titleOf } from '@ax/skills-parser';
export type { ManifestCode, ParsedManifest, ParseResult } from '@ax/skills-parser';
