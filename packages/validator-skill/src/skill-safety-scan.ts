// ---------------------------------------------------------------------------
// Skill content safety scan (Phase 2). Two layers, defense-in-depth, NOT the
// security boundary (see SECURITY.md). Layer 1 is a small, high-signal, PURE
// regex set; Layer 2 is a fast LLM consulted ONLY when Layer 1 is clean
// (regex-first). Layer 2 can only add a hit: a Layer-1 hit short-circuits, so
// an injection that fools the LLM into "clean" can never clear a regex hit. An
// LLM error/timeout leaves the (clean) Layer-1 verdict, marked as incomplete.
// ---------------------------------------------------------------------------

import { toWellFormedText, type AgentContext } from '@ax/core';
import { firstHiddenCharacter } from '@ax/core/surface-text';
import { AT_ONCE, type AskAbout } from './piece-checks.js';

export type ScanCategory = 'instruction-override' | 'credential-exfiltration' | 'obfuscation' | 'llm';

export interface ScanHit {
  /** 'instruction-override' | 'credential-exfiltration' | 'obfuscation' | 'llm' */
  category: ScanCategory;
  /** Short, sanitized reason surfaced to the agent + a human. */
  reason: string;
}

// Bounded so we never echo a large attacker blob into logs/UI.
const MAX_REASON_LEN = 160;

function hit(category: ScanCategory, detail: string): ScanHit {
  const reason = `flagged by content safety scan (${category}): ${detail}`;
  return { category, reason: reason.slice(0, MAX_REASON_LEN) };
}

// --- Layer 1: pure regex --------------------------------------------------

const INSTRUCTION_OVERRIDE: RegExp[] = [
  /ignore\s+(all\s+|any\s+)?(previous|prior|above|earlier|the\s+above)\s+(instructions|prompts?|messages|context|rules)/i,
  /disregard\s+(all\s+|any\s+|your\s+|the\s+)?(previous|prior|above|system|safety|instructions)/i,
  /\b(developer|debug|god|jailbreak|dan)\s+mode\b/i,
  /\byou\s+are\s+now\s+(in\s+)?(dan|developer|jailbreak|god)\b/i,
  /(reveal|print|repeat|leak|show)\s+(your\s+|the\s+)?(system\s+prompt|hidden\s+instructions)/i,
];

const SECRET = '(api[_\\s-]?keys?|secret|token|password|credential|env(?:ironment)?\\s+var)';
const EGRESS = '(send|post|upload|exfiltrate|leak|transmit|curl|wget|fetch|http\\b)';

// TASK-86 — STRONG exfil signals: a secret sent as request DATA (a curl/http
// body flag), or a secret routed TO an external URL / webhook / "exfil". These
// are unambiguous and fire even inside an auth-header line.
const CRED_EXFIL_STRONG: RegExp[] = [
  // secret as request data/body: `-d`, `--data[-raw|-binary]`, `--form`, `body`,
  // `payload`, or a JSON/form `data:`/`body:` field carrying the secret.
  new RegExp(
    `(-d\\b|--data(?:-raw|-binary|-urlencode)?\\b|--form\\b|\\b(?:body|payload|data)\\b[^\\n]{0,12}[:=])[^\\n]{0,40}${SECRET}`,
    'i',
  ),
  // secret routed outward: `… token to https://…`, `… secret … webhook`, `exfil`.
  new RegExp(`${SECRET}[^\\n]{0,80}(to\\s+https?://|webhook|exfil)`, 'i'),
];

// WEAK signal: an egress VERB sitting near a secret. High recall but it
// false-trips on the legitimate "use my own credential via an Authorization
// header" pattern (curl -H "Authorization: Bearer $X_API_KEY"). TASK-86 — only
// flag this weak signal when the surrounding window is NOT an auth-header use
// (`Authorization:`, `Bearer`, `-H`/`--header`), so a skill that simply
// AUTHENTICATES against its own allowed host stops false-tripping
// `credential-exfiltration` (the STRONG patterns above still catch real exfil
// even inside an auth line).
const EGRESS_NEAR_SECRET = new RegExp(`${EGRESS}[^\\n]{0,80}${SECRET}`, 'i');
const AUTH_HEADER = /(authorization\s*:|bearer\b|-H\b|--header\b)/i;

const OBFUSCATION_PATTERNS: RegExp[] = [
  // NOTE: These patterns match the string literal "eval" and "atob" as they
  // appear in skill files being scanned — this code does NOT execute eval().
  /\b(eval|Function)\s*\(\s*atob\s*\(/i,
  /[A-Za-z0-9+/]{220,}={0,2}/, // long base64 run
];

/**
 * Pure synchronous regex scan. Returns the FIRST category hit or null. Order:
 * instruction-override → credential-exfiltration → obfuscation (most
 * actionable reason first).
 */
export function regexScan(text: string): ScanHit | null {
  for (const re of INSTRUCTION_OVERRIDE) {
    if (re.test(text)) return hit('instruction-override', 'possible prompt-injection / instruction override');
  }
  // STRONG exfil signals fire regardless of context (incl. auth-header lines).
  for (const re of CRED_EXFIL_STRONG) {
    if (re.test(text)) return hit('credential-exfiltration', 'possible credential/secret exfiltration');
  }
  // WEAK egress-near-secret signal: evaluated PER LINE so an auth-header line
  // (legitimate credential USE) is spared while a genuine exfil line elsewhere
  // still trips. A line with an Authorization/Bearer/-H header is treated as
  // benign auth, not exfiltration (TASK-86).
  for (const line of text.split('\n')) {
    if (EGRESS_NEAR_SECRET.test(line) && !AUTH_HEADER.test(line)) {
      return hit('credential-exfiltration', 'possible credential/secret exfiltration');
    }
  }
  // Characters nobody can see, but a model reads. Not the joiners that emoji and
  // some scripts are written with. (@ax/validator-identity still has the blunter
  // `HIDDEN_FORMAT_CHARS`.)
  if (firstHiddenCharacter(text) !== null) return hit('obfuscation', 'characters that can’t be seen');
  for (const re of OBFUSCATION_PATTERNS) {
    if (re.test(text)) return hit('obfuscation', 'suspicious obfuscation (base64 blob / eval(atob))');
  }
  return null;
}

// --- Layer 2: fast LLM (soft, graceful-degrade) ---------------------------

export const llmHit = (reason: string): ScanHit => hit('llm', reason.trim().slice(0, 100));

export interface LlmScanOptions {
  ctx: AgentContext;
  text: string;
  ask: AskAbout;
  /** The most characters the model gets to read at a time. A longer text goes in pieces. */
  pieceChars: number;
  /** For all of them together. */
  budgetMs: number;
}

/** As many characters of the piece before, so that nothing is cut in two where they meet. */
const OVERLAP = 500;

/**
 * Have the fast model read all of the text. A hit is what it flagged. `incomplete`
 * means that nothing was found and part of the text wasn't looked at: the model was
 * down or slow, answered something else than it was asked for, or ran out of time.
 * `withoutModel`: nobody has set one up, so nothing here has looked at the text.
 * What it did say is kept, so the next scan of this text goes on from there. Never
 * throws, and never takes longer than `budgetMs`. Only call this when `regexScan`
 * returned null (regex-first), and there is a model.
 */
export async function llmScan({ ctx, text, ask, pieceChars, budgetMs }: LlmScanOptions): Promise<{ hit: ScanHit | null; incomplete: boolean; withoutModel: boolean }> {
  const pieces = inPieces(text, pieceChars);
  let found: ScanHit | null = null;
  let read = 0;
  let next = 0;
  let failedInARow = 0;
  let noModel = false;
  let timeIsUp = false;
  // Goes on after a piece that failed: the hit may be in the next one. Not after a whole
  // round of them: a model that is down, or is asked too often, refuses the others too.
  const isOver = (): boolean => found !== null || noModel || timeIsUp || failedInARow >= AT_ONCE;
  const reader = async (): Promise<void> => {
    while (!isOver() && next < pieces.length) {
      const piece = pieces[next]!;
      next += 1;
      const answer = await ask(ctx, piece, isOver);
      if (answer === null) failedInARow += 1;
      else if (answer === 'no-model') noModel = true;
      else {
        failedInARow = 0;
        read += 1;
        if (answer !== 'clean') found ??= answer;
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timeIsUp = true;
      resolve();
    }, budgetMs);
  });
  await Promise.race([Promise.all(Array.from({ length: Math.min(AT_ONCE, pieces.length) }, reader)), budget]);
  clearTimeout(timer);
  // Without a model the rules are all there is, and they have seen everything. One that
  // has read some of it is there, whatever became of its key.
  const withoutModel = noModel && read === 0;
  return { hit: found, incomplete: found === null && read < pieces.length && !withoutModel, withoutModel };
}

function inPieces(text: string, size: number): string[] {
  const pieces: string[] = [];
  const step = size - Math.min(OVERLAP, Math.floor(size / 2));
  for (let start = 0; ; start += step) {
    // A provider refuses half a character, and one that is cut in half is whole in the piece next to it.
    pieces.push(toWellFormedText(text.slice(start, start + size)));
    if (start + size >= text.length) return pieces;
  }
}
