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
// 40,000 characters holds 100 skills at the longest name (64) and description
// (240) AX allows, about 31,000, plus connectors and the CLI's own skills.
// `bundled-skills-real-sdk.e2e.test.ts` checks both on the real binary.
//
// Ordering contract: main.ts spreads this AFTER ...proxyStartup.providerEnv, in
// the same floor as buildBundledSkillsEnv(). A credential slot with this name
// would otherwise arrive there as a placeholder and shrink the listing again.
// ---------------------------------------------------------------------------

/** The CLI's character budget for its skill listing. A fresh object each call. */
export function buildSkillListingEnv(): Record<string, string> {
  return { SLASH_COMMAND_TOOL_CHAR_BUDGET: '40000' };
}
