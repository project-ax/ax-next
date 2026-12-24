/**
 * The characters that let text rewrite the surface it is drawn on — the ONE
 * copy of that class in this repo (TASK-562, CLAUDE.md invariant 4).
 *
 * Import it from `@ax/core/surface-text`. That subpath is deliberate: this file
 * imports nothing, so the channel-web SPA can bundle it without pulling the
 * kernel's hook bus into the browser, and every plugin already depends on
 * `@ax/core`, so no consumer needs a cross-plugin import (invariant 2).
 * `scripts/__tests__/surface-text-single-owner.test.js` fails the PR that adds a
 * second, hand-written copy anywhere in production source.
 *
 * What is in the class, and why:
 *
 *   - C0 and C1 controls (U+0000–U+001F, U+007F–U+009F). A newline forges a
 *     second line in a label, a log or a hold note. TAB, LF and CR are
 *     included here; `stripSurfaceRewritersFromDocument` is the variant that
 *     keeps them.
 *   - Bidi controls: the embeddings and overrides U+202A–U+202E, the isolates
 *     U+2066–U+2069, and the marks U+200E, U+200F and U+061C. A lone U+202E
 *     reverses the visual order of everything after it (Trojan Source,
 *     CVE-2021-42574), and an unterminated isolate leaks that reordering into
 *     whatever the renderer draws next.
 *   - The zero-width family: U+200B–U+200D, the word joiner and invisible
 *     maths operators U+2060–U+2064, and U+FEFF (BOM / zero-width no-break
 *     space). Invisible, so two different strings look identical and a word
 *     can hide inside another.
 *   - LINE SEPARATOR and PARAGRAPH SEPARATOR (U+2028, U+2029). A renderer
 *     treats them as line breaks even though they are not CR/LF, so they forge
 *     a second line past a check that only looked for `\n`.
 *
 * Not every text fence uses this yet. Three strip C0/C1 controls ONLY, for
 * one-line log / prompt output, and let the bidi and zero-width half through:
 * `oneLine` in @ax/decisions `templates.ts`, `OTHER_CONTROLS` in @ax/memory
 * `render.ts`, and `sanitizeOneLine` in @ax/sandbox-protocol
 * `service-diagnosis.ts`. The single-owner guard cannot see them because they
 * name no bidi control. Whether they should adopt this class is a separate
 * follow-up, not something a reader should assume is already done.
 *
 * Before TASK-562 six of the seven copies of this class stopped short of
 * U+2060–U+2064 and U+2028/U+2029; they passed straight through.
 *
 * Written as `\uXXXX` escapes, never literal characters: an invisible character
 * in source is exactly the problem this file exists to fence, and a raw control
 * byte makes git treat the file as binary.
 */

/** The class body for C0/C1 controls. Composed below, not exported. */
const CONTROLS = '\\u0000-\\u001F\\u007F-\\u009F';

/** The class body for the invisible / direction-changing format characters. */
const FORMAT =
  '\\u061C\\u200B-\\u200F\\u2028\\u2029\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u2069\\uFEFF';

/** Controls minus TAB (U+0009), LF (U+000A) and CR (U+000D). */
const CONTROLS_EXCEPT_LAYOUT = '\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F';

/**
 * Matches ONE character that rewrites the surface: a control or an invisible /
 * bidi format character. Not global, so `.test()` carries no `lastIndex`
 * between calls and is safe to share.
 */
export const REWRITES_THE_SURFACE: RegExp = new RegExp(`[${CONTROLS}${FORMAT}]`);

/**
 * Matches ONE invisible or bidi format character, WITHOUT the C0/C1 controls.
 *
 * For scanners that read whole documents (a SKILL.md, an IDENTITY.md), where
 * newlines and tabs are the text's own structure rather than an attack. Not
 * global, for the same reason as `REWRITES_THE_SURFACE`.
 */
export const HIDDEN_FORMAT_CHARS: RegExp = new RegExp(`[${FORMAT}]`);

// Global run-matchers are private: a shared `/g` regex is only safe with
// `.replace`, and one caller reaching for `.test` would inherit another's
// `lastIndex`. The functions below are the only way out.
const SURFACE_RUNS = new RegExp(`[${CONTROLS}${FORMAT}]+`, 'g');
const DOCUMENT_REWRITERS = new RegExp(`[${CONTROLS_EXCEPT_LAYOUT}${FORMAT}]`, 'g');

/**
 * Replace each RUN of surface-rewriting characters with `replacement`.
 *
 * Pass `' '` (the default) for a label, so a name that leaned on a control to
 * separate two words still reads as two words; pass `''` for a token that has
 * to round-trip unchanged. Callers that want one plain line collapse the
 * remaining whitespace themselves.
 */
export function replaceSurfaceRewriters(value: string, replacement = ' '): string {
  return value.replace(SURFACE_RUNS, replacement);
}

/**
 * Remove every surface-rewriting character EXCEPT tab, newline and carriage
 * return — the variant for a document body, where those three are structure.
 */
export function stripSurfaceRewritersFromDocument(text: string): string {
  return text.replace(DOCUMENT_REWRITERS, '');
}

/**
 * Everything a page draws as nothing, plus the controls and the two separators
 * above. Unicode's default-ignorable characters take in all of {@link FORMAT}
 * and what it leaves out: the tag characters, which a model reads as the ASCII
 * they shadow, variation selectors, soft hyphens and fillers. The rest here
 * aren't default-ignorable but draw as nothing all the same: the annotation
 * controls, the Khitan filler and the null notehead.
 */
const UNSEEN =
  `\\p{Default_Ignorable_Code_Point}\\u2028\\u2029\\uFFF9-\\uFFFB\\u{16FE4}\\u{1D159}${CONTROLS_EXCEPT_LAYOUT}`;

/** The scripts whose letters take a joiner or a non-joiner after them. */
const JOINING_SCRIPTS = [
  'Arab', 'Syrc', 'Nkoo', 'Mong', 'Deva', 'Beng', 'Guru', 'Gujr', 'Orya',
  'Taml', 'Telu', 'Knda', 'Mlym', 'Sinh', 'Khmr', 'Mymr', 'Tibt',
];
/** The ones written without spaces, where U+200B marks the end of a word. */
const UNSPACED_SCRIPTS = ['Khmr', 'Thai', 'Laoo', 'Mymr'];
/**
 * A letter of one of `scripts` with its marks. Never one that draws as nothing
 * itself, as a Mongolian selector or a Khmer filler does: two of those could
 * each excuse the other, and a row of them would say something nobody sees.
 */
const letterOf = (scripts: readonly string[]): string => {
  const inScript = `[${scripts.map((s) => `\\p{Script_Extensions=${s}}`).join('')}]`;
  const seen = (kind: string): string => `(?!\\p{Default_Ignorable_Code_Point})(?=\\p{${kind}})${inScript}`;
  return `${seen('L')}(?:${seen('M')})*`;
};

const EMOJI = '\\p{Extended_Pictographic}[\\uFE0E\\uFE0F]?\\p{Emoji_Modifier}?';

/**
 * Where real writing has one of {@link UNSEEN}. Each of these starts with
 * something a person sees, and has no more hidden characters than it needs. So
 * none can lean on another, and no row of them gets through. What can still be
 * hidden is a choice or two for each emoji or letter on the page: whether it has
 * a selector, or a joiner after it. No model reads that as words.
 */
const WRITTEN = [
  // England, Scotland and Wales. No other flag is made of tag characters.
  '\\u{1F3F4}\\u{E0067}\\u{E0062}(?:\\u{E0065}\\u{E006E}\\u{E0067}|\\u{E0073}\\u{E0063}\\u{E0074}|\\u{E0077}\\u{E006C}\\u{E0073})\\u{E007F}',
  `${EMOJI}(?:\\u200D${EMOJI})*`,
  '[0-9#*]\\uFE0F\\u20E3',
  `${letterOf(JOINING_SCRIPTS)}[\\u200C\\u200D]`,
  `${letterOf(UNSPACED_SCRIPTS)}\\u200B`,
  // Mongolian picks a letter's form with a selector, and sets off a last vowel.
  '[\\u1820-\\u1878\\u1880-\\u18AA][\\u180B-\\u180D\\u180F]?\\u180E?',
].join('|');

// What is written comes first, so that a match of the group is one that isn't.
// No lookbehind: the SPA bundles this file, and older browsers can't parse one.
const WRITTEN_OR_UNSEEN = new RegExp(`${WRITTEN}|([${UNSEEN}])`, 'gu');

/**
 * The first character in a document that a person can't see and that ordinary
 * writing doesn't need, or null. Joiners inside emoji and in the scripts that
 * use them are fine, and so are tabs and line breaks. Marks that only change the
 * direction of text aren't: they can make it read as something it isn't.
 *
 * For text that a person agrees to and a model then reads, where anything hidden
 * is something nobody agreed to. `index` counts UTF-16 code units, from 0.
 *
 * {@link REWRITES_THE_SURFACE} and {@link HIDDEN_FORMAT_CHARS} are blunter, and
 * miss what this knows from {@link UNSEEN}. They stay as they are for the labels
 * and documents that already go through them.
 */
export function firstHiddenCharacter(text: string): { codePoint: number; index: number } | null {
  for (const match of text.matchAll(WRITTEN_OR_UNSEEN)) {
    if (match[1] !== undefined) return { codePoint: match[1].codePointAt(0)!, index: match.index };
  }
  return null;
}
