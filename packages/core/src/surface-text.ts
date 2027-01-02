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
 * Not every text fence uses this yet. Two strip C0/C1 controls ONLY, for
 * one-line log / prompt output, and let the bidi and zero-width half through:
 * `oneLine` in @ax/decisions `templates.ts`, and `sanitizeOneLine` in
 * @ax/sandbox-protocol `service-diagnosis.ts`. The single-owner guard cannot see
 * them because they name no bidi control. Whether they should adopt this class
 * is a separate follow-up, not something a reader should assume is already done.
 * (@ax/memory `render.ts` has a controls class too, and takes the rest out with
 * `hiddenCharacters` below: a memory may be in a language that needs its joiners.)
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
 * they shadow, variation selectors, soft hyphens and fillers.
 *
 * The rest aren't default-ignorable. In order: the Syriac abbreviation, Braille's
 * space, the Mac's own hints in the private-use area, the annotation controls,
 * the object replacement character, the stacking of hieroglyphs with their two
 * blanks, the Khitan filler and the null notehead. The tests list everything
 * that was looked at and left out, such as spaces and the rest of private use.
 */
const UNSEEN =
  '\\p{Default_Ignorable_Code_Point}\\u2028\\u2029\\u070F\\u2800\\uF860-\\uF87F\\uFFF9-\\uFFFC' +
  `\\u{13430}-\\u{13442}\\u{16FE4}\\u{1D159}${CONTROLS_EXCEPT_LAYOUT}`;

/** The scripts whose letters take a joiner or a non-joiner after them. */
const JOINING_SCRIPTS = [
  'Arab', 'Syrc', 'Nkoo', 'Mong', 'Deva', 'Beng', 'Guru', 'Gujr', 'Orya',
  'Taml', 'Telu', 'Knda', 'Mlym', 'Sinh', 'Khmr', 'Mymr', 'Tibt', 'Bali', 'Java',
];
/** The ones written without spaces, where U+200B marks a place to break the line. */
const UNSPACED_SCRIPTS = ['Khmr', 'Thai', 'Laoo', 'Mymr', 'Bali', 'Java', 'Lana'];
/**
 * A character of one of `scripts`, of one kind. Never one that draws as nothing
 * itself, as a Mongolian selector or a Khmer filler does: two of those could each
 * excuse the other, and a row of them would say something nobody sees.
 */
const seenOf = (kind: '\\p{L}' | '\\p{M}' | '\\P{M}', scripts: readonly string[]): string =>
  `(?![${UNSEEN}])(?=${kind})[${scripts.map((s) => `\\p{Script_Extensions=${s}}`).join('')}]`;
const letterOf = (scripts: readonly string[]): string => seenOf('\\p{L}', scripts);
const marksOf = (scripts: readonly string[]): string => `(?:${seenOf('\\p{M}', scripts)})*`;
/**
 * Digits and signs too: Khmer breaks a line between a year and the full stop. Not a mark, which needs a letter.
 * The baht and the kip sign are of no script in Unicode, and stand beside a price like Khmer's own riel sign.
 */
const UNSPACED = `(?:${seenOf('\\P{M}', UNSPACED_SCRIPTS)}|[\\u0E3F\\u20AD])`;
/** What may stand between such a character and a break: brackets, quotes, a full stop, or Markdown's bold italics. */
const SIGNS = '\\p{P}{0,3}';

/**
 * A joiner before a letter that uses them, or a word break before something of a
 * script that has them. It may follow anything a person sees: Persian writes PDF,
 * a non-joiner and then its plural ending, and Khmer and Thai break words after a
 * number or a Latin word. Up to three brackets or other signs may come first, as in
 * (บาท) or **บาท**. A second break among them has no letter of its own, and is found.
 */
const BEFORE_A_WORD =
  `(?:[\\u200C\\u200D](?=${letterOf(JOINING_SCRIPTS)})|\\u200B(?=${SIGNS}${UNSPACED}))`;

const EMOJI = '\\p{Extended_Pictographic}[\\uFE0E\\uFE0F]?\\p{Emoji_Modifier}?';
const PICTURE = [
  // England, Scotland and Wales. No other flag is made of tag characters.
  '\\u{1F3F4}\\u{E0067}\\u{E0062}(?:\\u{E0065}\\u{E006E}\\u{E0067}|\\u{E0073}\\u{E0063}\\u{E0074}|\\u{E0077}\\u{E006C}\\u{E0073})\\u{E007F}',
  `${EMOJI}(?:\\u200D${EMOJI})*`,
  '[0-9#*]\\uFE0F\\u20E3',
].join('|');

/**
 * Where real writing has one of {@link UNSEEN}. Each of these has something a
 * person sees for itself, and no more hidden characters than it needs. So none
 * can lean on another, and no row of them gets through. What can still be hidden
 * is a choice or two for each letter, digit, sign or emoji on the page: whether it
 * has a selector, or a joiner or a break beside it. No model reads that as words.
 */
const WRITTEN = [
  `(?:${PICTURE})${BEFORE_A_WORD}?`,
  `${letterOf(JOINING_SCRIPTS)}${marksOf(JOINING_SCRIPTS)}[\\u200C\\u200D]`,
  `${UNSPACED}${marksOf(UNSPACED_SCRIPTS)}${SIGNS}\\u200B`,
  // Mongolian picks a letter's form with a selector, and sets off a last vowel.
  '[\\u1820-\\u1878\\u1880-\\u18AA][\\u180B-\\u180D\\u180F]?\\u180E?',
  `[^\\s${UNSEEN}]${BEFORE_A_WORD}`,
  // The abbreviation mark comes before its letters, and Braille's space after a cell with dots.
  `\\u070F(?=${letterOf(['Syrc'])})`,
  '[\\u2801-\\u28FF]\\u2800',
].join('|');

// What is written comes first, so that a match of the group is one that isn't.
// No lookbehind: the SPA bundles this file, and older browsers can't parse one.
const WRITTEN_OR_UNSEEN = new RegExp(`${WRITTEN}|([${UNSEEN}])`, 'gu');

export interface HiddenCharacter {
  codePoint: number;
  /** In UTF-16 code units, from 0. */
  index: number;
}

/**
 * Every character in a document that a person can't see and that ordinary writing
 * doesn't need, in order. Joiners inside emoji and beside the letters that use
 * them are fine, and so are tabs and line breaks. Marks that only change the
 * direction of text aren't: they can make it read as something it isn't.
 *
 * For text that a person agrees to and a model then reads, where anything hidden
 * is something nobody agreed to.
 *
 * {@link REWRITES_THE_SURFACE} and {@link HIDDEN_FORMAT_CHARS} are blunter, and
 * miss what this knows from {@link UNSEEN}. They stay as they are for the labels
 * and documents that already go through them.
 */
export function* hiddenCharacters(text: string): Generator<HiddenCharacter, void, undefined> {
  for (const match of text.matchAll(WRITTEN_OR_UNSEEN)) {
    if (match[1] !== undefined) yield { codePoint: match[1].codePointAt(0)!, index: match.index };
  }
}

/** The first of {@link hiddenCharacters}, or null. */
export function firstHiddenCharacter(text: string): HiddenCharacter | null {
  return hiddenCharacters(text).next().value ?? null;
}

const EVERY_UNSEEN = new RegExp(`[${UNSEEN}]`, 'gu');

/**
 * The text without any character that {@link firstHiddenCharacter} knows, the
 * ones that writing needs too. For telling whether two names look the same, never
 * for text that is shown or kept: Persian without its non-joiners is misspelt.
 */
export function withoutHiddenCharacters(text: string): string {
  return text.replace(EVERY_UNSEEN, '');
}
