// ---------------------------------------------------------------------------
// Room for every skill's description in the CLI's skill listing.
//
// The model picks a skill from a listing the CLI writes: a name and a
// description each. The CLI gives that listing a fixed number of characters and
// shortens the descriptions to fit. Its default is far too small for a company's
// skills. Measured on the pinned binary (2.1.119): with 100 skills and
// 240-character descriptions, not one description arrives whole, so the model
// can't tell when a skill applies.
//
// 48,000 holds 100 skills at the longest name (64), title (60) and description
// (240) AX allows, with ten connectors and the skills that AX and the CLI bring:
// that listing is about 40,700. Past the limit the CLI cuts the end off every long
// description, not only the last ones, and a title is at the front of its own.
//
// The CLI counts columns, not characters: a Chinese character is two. So 100
// skills in Chinese are whole up to descriptions of about 190, titles included.
// `bundled-skills-real-sdk.e2e.test.ts` checks this on the real binary.
//
// Ordering contract: session-options.ts spreads this AFTER ...providerEnv, in
// the same floor as buildBundledSkillsEnv(). A credential slot with this name
// would otherwise arrive there as a placeholder and shrink the listing again.
// ---------------------------------------------------------------------------

/** The CLI's character budget for its skill listing. A fresh object each call. */
export function buildSkillListingEnv(): Record<string, string> {
  return { SLASH_COMMAND_TOOL_CHAR_BUDGET: '48000' };
}
