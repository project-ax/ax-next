/**
 * workspace-steps — what the agent actually DID, shaped once for both paths.
 *
 * The workspace shows a turn twice: live, off SSE frames read in the browser,
 * and again on reload, off the stored transcript read by
 * `GET /api/workspace/agents/:id`. Until TASK-352 both showed the turn's text
 * and nothing else, so a turn that ran six tools looked identical to a turn
 * that answered from memory. This module is the producer the `steps`
 * `ThreadMessage` variant never had.
 *
 * WHY ONE MODULE AND NOT TWO PRODUCERS. The two paths start from different
 * inputs — live `tool-use` / `tool-result` frames on one side, persisted
 * `tool_use` / `tool_result` content blocks on the other — and that is exactly
 * the shape that drifts. A seam that exists only because two call sites format
 * independently is a seam nobody introduced on purpose and nobody notices for
 * months. So each path normalizes its own input into {@link WorkspaceToolCall}
 * and then BOTH call {@link shapeSteps}; the wording, the count and the status
 * ordering have one home (invariant 4).
 *
 * WHAT THAT DOES AND DOES NOT BUY, because "symmetry" claimed flatly would be
 * an overclaim. It buys the SENTENCES: no step can read one way live and
 * another way after a reload, and no second formatter exists to make it. It
 * does NOT buy the GROUPING. The SDK splits a multi-step reply into one
 * assistant turn per message and `@ax/agent-claude-sdk-runner-host`'s parser
 * deliberately does not coalesce across them, while the live wire carries no
 * message boundary at all — so reload draws one panel per assistant turn where
 * live draws one for the whole reply. That difference predates this module (a
 * reply already arrives live as one accumulating bubble and comes back as
 * several) and closing it means teaching the live path about turn boundaries.
 * `src/__tests__/workspace-steps-seam.test.tsx` pins both halves: the
 * sentences agree, the panel counts are allowed to differ.
 *
 * WHAT IS DELIBERATELY NOT HERE: thinking. The model's scratchpad does not
 * reach this surface on either path and this module has no branch for it. The
 * workspace route calls `conversations:get` UNFILTERED — chat gates reasoning
 * behind `?includeThinking=true` and the workspace has no such gate — so
 * `renderableText`'s text-blocks-only filter is the only thing keeping
 * chain-of-thought off this wire (invariant J4). Tool steps are additive to
 * that filter, never a relaxation of it.
 *
 * No React, no chat imports: the server route imports this too. That is also
 * why the relative imports below carry `.js`: this module is loaded by Node
 * (through `server/routes-workspace.ts`) as well as by the browser bundle, and
 * Node's ESM resolver does not guess extensions. Most of `lib/` is
 * browser-only and gets away without them; anything the server can reach
 * cannot. `__tests__/server-import-extensions.test.ts` checks the whole
 * server-reachable graph rather than trusting this note.
 */
import { titleOf } from '@ax/skills-parser';
import { fenceLine } from './fence-line.js';
import { isSkillId } from './skill-id.js';
import { stripMcpToolPrefix } from './tool-name.js';
import {
  connectorToolLabel,
  toolMatchName,
  type ConnectorNames,
} from './connector-tool-label.js';

/**
 * Where one tool call got to.
 *
 * The same four words the deleted chat UI's `lib/tool-step-status.ts` used to
 * classify its tool parts into, and the same ordering rule: **running →
 * waiting → failed → done**. A hold sits ABOVE a failure per call, because a
 * call waiting on a person has not run and has not failed, and calling a
 * pending decision a failure tells the reader the thing is over when it is
 * in fact waiting on them.
 *
 * We restate the union rather than importing that module's classifier (back
 * when it still existed), for a concrete reason and not a stylistic one:
 * `toolStepStatus` resolved `waiting` by looking the call id up in
 * `tool-held.ts`'s module-global map, and the only writers to that map were
 * `lib/transport.ts` and `lib/history-adapter.ts` — chat's two readers,
 * neither of which ran on this surface. Reusing it here would have returned
 * `waiting` never, which is the one answer that must not be wrong.
 *
 * `settled` is a fifth word chat never needed (TASK-517): a call that WAS held
 * and whose question has since been answered — or has lapsed. The transcript's
 * `held: true` records what was true at turn end, and on reload it used to
 * read "waiting for you" forever. It is NOT `done`: an approval the agent never
 * took up did not run, and a declined one never will, so a settled row claims
 * neither. See {@link settleHolds}.
 */
export type WorkspaceStepStatus = 'running' | 'waiting' | 'settled' | 'failed' | 'done';

/** One tool call, normalized out of whichever path saw it. */
export interface WorkspaceToolCall {
  /** The call id. A dedup/merge key only — never rendered. */
  id: string;
  /**
   * The tool's wire name, `mcp__<server>__` prefix and all. Stripped here, so
   * neither caller has to remember to (TASK-260/TASK-271): nobody should read
   * `mcp__linear__create_issue` on screen.
   */
  name: string;
  /**
   * The host-authored activity phrase when the producer had one. Preferred
   * over the tool name, which is why it is carried separately rather than
   * pre-resolved by the caller — resolving it in two places is how the live
   * row and the reloaded row end up reading differently.
   */
  phrase?: string | undefined;
  /**
   * The short "which one" of this call — the command a `Bash` ran, the file a
   * `Write` wrote — already derived and fenced by {@link stepDetail}.
   *
   * ALREADY DERIVED is the point, and it is a capability decision (invariant
   * 5), not a style one. A tool's raw input is model-authored and this surface
   * has no renderer for it, so neither path hands the input itself to a step
   * row: each normalizer calls `stepDetail` at its own edge and passes on the
   * one bounded line that comes back. The live path keeps dropping `input` at
   * `workspace-api.ts` exactly as it did before.
   */
  detail?: string | undefined;
  /** The id of the skill this call opens, from {@link stepSkill}. */
  skill?: string | undefined;
  /**
   * What the agent was setting out to do with this call, in one plain line
   * ("Working out the leg motion with a script."): the host's summary of the
   * reasoning that came before it (`@ax/step-summaries`). Never the reasoning
   * itself. Untrusted model text, fenced again by `shapeSteps`.
   */
  intent?: string | undefined;
  status: WorkspaceStepStatus;
}

/**
 * One row in the panel: the sentence, and the state that sentence is in.
 *
 * WHY THE STATUS RIDES ALONG rather than being baked into the sentence and
 * thrown away. Until TASK-419 a row was a bare string, so a failed step and a
 * finished one reached the renderer as the same kind of thing and were drawn
 * the same way — same colour, same weight, no mark — with the difference
 * carried entirely by three trailing words in identical grey. A walk against
 * the live deployment read a step that had failed as one that had worked,
 * which is worse than an uninformative row: it is a false one.
 *
 * Everywhere else in the product a failure is `text-destructive` and a hold is
 * `text-warning` (the activity feed, chat's tool panel). The renderer cannot
 * apply those from a string without matching our own copy back out of it,
 * which would put two modules in charge of one sentence. So it gets the state.
 */
export interface WorkspaceStep {
  /**
   * What the row says, in plain words — "Read index.ts", "Ran a command",
   * "Searching memory". Already fenced. A status other than `done` carries its
   * suffix here too ("— didn't finish"), so the words never depend on colour.
   */
  text: string;
  status: WorkspaceStepStatus;
  /**
   * What sort of thing the step was — see {@link StepKind}. Optional on the
   * wire: a dev-fast SPA can meet a server that predates it, and an absent
   * kind reads as `other`.
   */
  kind?: StepKind;
  /**
   * The raw "which one" — the command, the path, the query — fenced by
   * {@link stepDetail}. Kept OUT of `text` so the default view reads like a
   * sentence; the panel shows it, in monospace, only when a row is opened.
   */
  detail?: string;
  /**
   * The same step in the present tense ("Running a command"), for the one
   * line a collapsed panel shows while the step is still going.
   */
  doing?: string;
  /** See {@link WorkspaceToolCall.intent}: what the agent meant this step to do. */
  intent?: string;
  /**
   * The id of the skill it opened. `text` calls the skill what its id says;
   * a page that knows its title says that instead ({@link nameSkill}).
   */
  skill?: string;
  /**
   * No row and no count (see {@link isHidden}). It still travels, so that the
   * summary the agent gave it goes to the steps it also stood for.
   */
  hidden?: true;
  /**
   * A row but no count: a skill that didn't open and that we can't name. "Used
   * a skill, skill" says nothing, and the row has it.
   */
  uncounted?: true;
}

/**
 * The handful of things an agent does over and over, which is what lets a
 * panel say "Read 4 files, ran 31 commands" instead of listing 48
 * rows — and lets a run of the same kind fold into one "Ran 6 commands" row.
 *
 * Classified off the BUILT-IN tool names only (both runners share them:
 * Bash, Read, Write, Edit, Glob, Grep, …). Anything else — a catalog tool
 * with its own phrase, a connector tool, an MCP server's tool — is `other`
 * and keeps its own words.
 */
export type StepKind = 'read' | 'search' | 'command' | 'edit' | 'web' | 'other';

const KIND_BY_TOOL: Readonly<Record<string, StepKind>> = {
  Read: 'read',
  NotebookRead: 'read',
  LS: 'read',
  Glob: 'search',
  Grep: 'search',
  Bash: 'command',
  BashOutput: 'command',
  KillShell: 'command',
  KillBash: 'command',
  Write: 'edit',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  WebFetch: 'web',
  WebSearch: 'web',
};

/** The last path segment, so a row reads "Read index.ts", not the whole path. */
function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return at === -1 ? trimmed : trimmed.slice(at + 1) || trimmed;
}

/** The host of a URL, or `null` when it does not parse as one. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/**
 * A built-in step in plain words: past tense for the row, present tense for a
 * collapsed panel's live line. `null` for anything that is not a built-in we
 * have words for — those keep the phrase / connector / tool-name path.
 */
function builtinWords(
  tool: string,
  kind: StepKind,
  detail: string | undefined,
): { done: string; doing: string } | null {
  const file = detail !== undefined && detail.length > 0 ? baseName(detail) : null;
  switch (kind) {
    case 'read':
      return file !== null
        ? { done: `Read ${file}`, doing: `Reading ${file}` }
        : { done: 'Read a file', doing: 'Reading a file' };
    case 'search':
      return { done: 'Searched files', doing: 'Searching files' };
    case 'command':
      return { done: 'Ran a command', doing: 'Running a command' };
    case 'edit':
      if (tool === 'Write') {
        return file !== null
          ? { done: `Wrote ${file}`, doing: `Writing ${file}` }
          : { done: 'Wrote a file', doing: 'Writing a file' };
      }
      return file !== null
        ? { done: `Edited ${file}`, doing: `Editing ${file}` }
        : { done: 'Edited a file', doing: 'Editing a file' };
    case 'web': {
      if (tool === 'WebFetch') {
        const host = detail !== undefined ? hostOf(detail) : null;
        return host !== null
          ? { done: `Opened ${host}`, doing: `Opening ${host}` }
          : { done: 'Opened a web page', doing: 'Opening a web page' };
      }
      return { done: 'Searched the web', doing: 'Searching the web' };
    }
    case 'other':
      return null;
  }
}

/** The two fields the `steps` `ThreadMessage` variant carries. */
export interface WorkspaceStepPanel {
  /** The disclosure header — see {@link stepsTitle}. */
  label: string;
  /** One row per call, in call order. `label`'s count is `steps.length`. */
  steps: WorkspaceStep[];
}

/**
 * How much of a step row — tool name, and the qualifier beside it — reaches
 * the panel.
 *
 * ONE NUMBER, AND IT IS A FENCE, NOT A LAYOUT CLAMP. There used to be two:
 * 80 for the name and 60 for the detail, sized so that a row would fit on a
 * line. That made `fenceLine` do the LAYOUT — it writes a literal `…` when it
 * cuts — and a literal `…` on this surface has two costs TASK-436 measured.
 * It is indistinguishable from an ellipsis the model actually emitted, and it
 * corrupts a copy-paste of the row. Worse, it was the only copy: nothing else
 * carried the characters it removed, so a deep path or a long command was
 * unrecoverable by any means short of the API.
 *
 * So the row now wraps instead (TASK-503): every character is on screen,
 * nothing is clamped, and no `title` carries a second copy. This number goes
 * back to being what it always should have been: the bound on how much
 * untrusted text crosses onto the surface at all (invariant 5). "However
 * long the MCP server felt like" is not a size — the same reasoning the
 * decision caps in `routes-workspace.ts` are written to.
 *
 * WHY 200 AND NOT 400, which is what the decision/rail caps use. This one
 * still bounds untrusted text: `call.phrase` is host-authored, but
 * `call.name` is whatever an MCP server called its tool. 200 is a line's
 * worth of name with room to spare and no more.
 *
 * THE NAME AND THE QUALIFIER GET DIFFERENT NUMBERS, and they have to.
 * Collapsing them into one was the first draft of this card, and review
 * caught what it cost: see {@link STEP_DETAIL_MAX_CHARS}.
 */
export const STEP_NAME_MAX_CHARS = 200;

/**
 * How much of a call's INPUT reaches the row beside the tool name.
 *
 * SMALLER THAN THE NAME CAP ON PURPOSE, and the reason is no longer layout —
 * the row wraps now, so this number governs only two things: how much of the
 * input is on screen (and so in a copy-paste), and how much untrusted text is
 * on the surface at all.
 *
 * Which makes it a SECURITY ceiling, because this is the model/tool-authored
 * half. Two of {@link DETAIL_KEYS} — `prompt` and `description` — hold text
 * the model wrote, and the workspace has no thinking gate (invariant J4).
 * Worse, {@link namesASecret} filters key NAMES, not values: a credential
 * arriving under an innocent name (`value`, `arg`, `data`) reaches the
 * fallback and is drawn up to this cap.
 *
 * That is why this is 120 and not 200. `fenceLine` returns a value UNCHANGED
 * when it fits, so the cap is the line between "a masked prefix" and "the
 * whole thing": most tokens in the 120–200 range stay masked at 120 and would
 * have been rendered entire at 200. 120 is `DECISION_SUMMARY_MAX_CHARS`, it
 * still holds an ordinary command and all but the deepest workspace paths,
 * and it costs roughly half the worst case that one shared number did.
 *
 * A row can therefore carry up to both caps together — name, `: `, qualifier.
 * That is the surface's real per-row budget for untrusted text; the number
 * that matters for exposure is this one, because it is the half a secret can
 * ride in on.
 */
export const STEP_DETAIL_MAX_CHARS = 120;

/**
 * What a step is called when nothing legible survives fencing — a tool name
 * made entirely of control characters, or an empty one.
 *
 * A row still appears. Dropping it would make the count disagree with what
 * happened, and "the agent ran something we cannot name" is a fact worth
 * showing; a silently shorter list is not.
 */
export const UNNAMED_STEP = 'Unnamed step';

/**
 * The input keys that answer "which one", in preference order.
 *
 * WHY A LIST AND NOT THE WHOLE OBJECT. A step row had no detail at all until
 * TASK-419, which is how a turn that ran `Bash` three times drew three rows
 * reading `Bash`, `Bash`, `Bash` — a list that reports a count and tells the
 * reader nothing else. The fix is the smallest thing that distinguishes one
 * call from the next, not the argument blob: `Write`'s input carries the whole
 * file it is writing, and a row is a line.
 *
 * The order is the order a person would ask in: what was run, then what it was
 * run on, then what was searched for or fetched. `content`-shaped keys are
 * deliberately absent — they are never the answer to "which one", and every
 * tool that has one also has a path or a command above it here.
 */
const DETAIL_KEYS = [
  'command',
  'file_path',
  'path',
  'notebook_path',
  'pattern',
  'query',
  'url',
  'title',
  'description',
  'prompt',
] as const;

/**
 * Key NAMES that must never choose a row's qualifier, whatever they hold.
 *
 * The ordered list above is safe by construction — nothing in it is a secret —
 * but the fallback takes the first string an UNKNOWN tool carries, and MCP
 * servers name their arguments whatever they like. A tool called as
 * `{ token: 'sk-live-…', resource: 'issues' }` would have drawn its row as the
 * leading {@link STEP_DETAIL_MAX_CHARS} characters of the token. That is a
 * prefix of a secret on screen, which is a worse worst case than "a less
 * useful string" — and it is why that cap is a fence and not a layout number.
 *
 * THE GUARD IS ON THE NAME, SO IT IS NOT THE WHOLE ANSWER. A secret under a
 * name this cannot recognise still reaches the fallback, which is the other
 * reason {@link STEP_DETAIL_MAX_CHARS} is kept small: the guard decides
 * WHETHER a value is drawn, the cap decides HOW MUCH of one that slipped past
 * it is.
 *
 * Matched WORD BY WORD rather than as substrings, so `apiKey`, `api_key` and
 * `AUTH_TOKEN` are all caught while `keyword`, `passenger` and `authored` are
 * not. A skipped key simply hands the choice to the next candidate; the row
 * falls back to its bare name if nothing else qualifies, which is where it was
 * before this card and is never worse than showing the secret.
 *
 * THE SMUSHED FORMS ARE ENUMERATED, and they have to be. `namesASecret` can
 * only find a boundary at a separator or a camel hump, so a delimiter-free
 * compound in one case — `apikey`, `APIKEY`, `authtoken` — stays a single
 * token and has to be in this set by name. The first review of this guard
 * caught it leaking on `apikey`: the smushed spelling of its OWN motivating
 * example, while `apiKey`, `api_key` and `API_KEY` were all handled. Measured
 * against ~50 names.
 *
 * And no, this cannot be a suffix rule instead. "Ends with `key`" would catch
 * `apikey` and also `monkey`, `donkey`, `turkey`, `hockey` and `whiskey` — the
 * `monkey` case is pinned in the tests. Enumeration is incomplete by nature
 * and a name nobody listed will get through; it is still the only rule here
 * that does not blank rows at random. **If you meet a spelling this misses,
 * add it — do not "generalise" it into a substring or suffix match.**
 *
 * ABBREVIATIONS BELONG HERE TOO. `pwd`, `pass`, `pat`, `creds` and `sig` are
 * among the commonest secret field names in the wild, and whole-word matching
 * means `pass` does NOT eat `passenger` any more than `key` eats `keyword` —
 * so the anti-substring reasoning never justified leaving them out.
 *
 * WHAT THIS DOES NOT DO, said out loud so nobody reads more into it: it filters
 * argument NAMES, not values. A secret pasted into a `Bash` command still
 * reaches the row, because `command` is exactly the thing a step row exists to
 * show and no heuristic can tell a password from an argument inside it. That is
 * the same exposure chat's tool panel has always had, to the same reader — the
 * signed-in owner of the agent, looking at their own agent's work.
 */
const SECRET_WORDS = new Set([
  // Whole words, found either alone or between separators / camel humps.
  'auth',
  'authorization',
  'bearer',
  'cred',
  'credential',
  'credentials',
  'creds',
  'jwt',
  'key',
  'keys',
  'otp',
  'pass',
  'passphrase',
  'passwd',
  'password',
  'pat',
  'pin',
  'pwd',
  'secret',
  'secrets',
  'sig',
  'signature',
  'token',
  'tokens',
  // Delimiter-free compounds, which the splitter cannot break apart. Spelled
  // in lower case because the comparison lowercases, so each of these also
  // covers its all-caps twin (`APIKEY`, `APITOKEN`).
  'accesskey',
  'accesstoken',
  'apikey',
  'apisecret',
  'apitoken',
  'authtoken',
  'bearertoken',
  'clientsecret',
  'idtoken',
  'privatekey',
  'refreshtoken',
  'secretkey',
  'sessiontoken',
]);

/*
  `session` IS DELIBERATELY ABSENT, and that is a decision rather than an
  oversight. A session *token* is already covered by `token` in every spelling
  that has a boundary (`sessionToken`, `session_token`) and by `sessiontoken`
  in the one that does not. What `session` on its own would blank is
  `sessionId` / `session_id` / `sessionName` — a correlation handle, not a
  credential — and blanking those costs a real qualifier on the one surface
  whose entire job is to say which call this was. `key` and `pin` are kept
  despite the same shape (`keyName`, `pinBoard`) because the secrets they
  cover are far commoner than those two names.
*/

/**
 * Does this argument name announce a secret?
 *
 * Splits on separators AND on camel humps — `apiKey` becomes `api` + `Key` —
 * without a lookbehind, which is not something to rely on across every browser
 * this bundle runs in.
 */
function namesASecret(key: string): boolean {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .some((word) => SECRET_WORDS.has(word.toLowerCase()));
}

/**
 * One tool call's input → the short line that tells it apart, or `undefined`.
 *
 * FENCED HERE, at the edge both paths share. The value is model-authored — it
 * is whatever the model decided to put in the tool's arguments — so it gets
 * the same treatment every other untrusted string on this surface gets: one
 * line, bounded, control and bidi characters neutralised. React escapes
 * markup, so the risk was never script; it is a row that reorders or hides
 * what the reader sees, in our voice (see `fence-line.ts`).
 *
 * `undefined` rather than an empty string when nothing legible survives, so a
 * row falls back to its bare name instead of ending in a dangling separator.
 * An unnamed-key tool (`TodoWrite`, whose input is a list) lands here too, and
 * that is correct: there is no "which one" to show.
 *
 * The fallback past {@link DETAIL_KEYS} is the first string-valued key the
 * object carries, in its own order, SKIPPING any key that names a secret (see
 * {@link SECRET_WORDS}). MCP servers name their arguments whatever they like,
 * and `create_issue` called on `{ title: … }` is exactly the case a fixed list
 * cannot enumerate. Every candidate is bounded and fenced, so the worst case is
 * a row qualified by a less useful string — or by nothing at all.
 */
export function stepDetail(input: unknown): string | undefined {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return undefined;
  }
  const args = input as Record<string, unknown>;
  const candidate = (key: string): string | null => {
    const value = args[key];
    if (typeof value !== 'string') return null;
    // The guard runs on the ordered pass too. Nothing in DETAIL_KEYS trips it
    // today; asking here rather than only in the fallback means a key added to
    // that list later cannot quietly opt out of it.
    // A recall ID links search candidates to selected evidence; it has no
    // meaning for the person reading an activity step.
    if (key === 'recallId' || namesASecret(key)) return null;
    return fenceLine(value, STEP_DETAIL_MAX_CHARS);
  };
  for (const key of DETAIL_KEYS) {
    const fenced = candidate(key);
    if (fenced !== null) return fenced;
  }
  for (const key of Object.keys(args)) {
    const fenced = candidate(key);
    if (fenced !== null) return fenced;
  }
  return undefined;
}

/** A summary is one short line; anything longer is not the summary we asked for. */
export const STEP_INTENT_MAX_CHARS = 120;

/**
 * The skill a call opens, or `undefined` for any other call and for an input
 * that names no skill. Both runners call the tool `Skill`: the Claude SDK's
 * takes `{ skill }`, the AI SDK one's `{ name }`. The CLI also takes the slash
 * of a slash command, and opens the same skill.
 */
export function stepSkill(toolName: string, input: unknown): string | undefined {
  if (toolName !== 'Skill' || input === null || typeof input !== 'object') return undefined;
  const { skill, name } = input as Record<string, unknown>;
  const asked = skill ?? name;
  if (typeof asked !== 'string') return undefined;
  const id = asked.trim().replace(/^\//, '');
  return isSkillId(id) ? id : undefined;
}

/** Suffixes that make a row say what state it is in, rather than implying one. */
const STATUS_SUFFIX: Record<Exclude<WorkspaceStepStatus, 'done'>, string> = {
  // "in progress", not "running": a program runs, a person's errand is in
  // progress, and this surface is written for the person.
  running: 'in progress',
  waiting: 'waiting for you',
  // Not "approved", not "done": the row cannot see which way the question
  // went, and an approval the agent never took up did not run. What it can
  // say truthfully is that the person is no longer being asked. The outcome
  // itself is "What it did"'s to report (the decision's receipt).
  settled: 'no longer waiting for you',
  failed: "didn't finish",
};

/**
 * The display name for one call: phrase first, then — for a connector tool —
 * "<connector> · <tool>" (TASK-744; never the namespace hash), then the
 * stripped tool name.
 */
function stepName(call: WorkspaceToolCall, connectors: ConnectorNames | undefined): string {
  return (
    fenceLine(call.phrase, STEP_NAME_MAX_CHARS) ??
    fenceLine(connectorToolLabel(call.name, connectors), STEP_NAME_MAX_CHARS) ??
    fenceLine(stripMcpToolPrefix(call.name), STEP_NAME_MAX_CHARS) ??
    UNNAMED_STEP
  );
}

/** How a step says it opened a skill. Only one that did open was "used". */
function skillWords(title: string, status: WorkspaceStepStatus): { text: string; doing: string } {
  const doing = `Using ${title}`;
  return { doing, text: status === 'done' ? `Used ${title}` : `${doing} — ${STATUS_SUFFIX[status]}` };
}

/** The same step, with the title a page has for its skill. */
export function nameSkill(step: WorkspaceStep, title: string): WorkspaceStep {
  return { ...step, ...skillWords(title, step.status) };
}

/** What we call a skill when all we have is its id. */
export const skillTitleFromId = (id: string): string => titleOf({ id });

/**
 * The panel's one-line title — what a COLLAPSED panel says.
 *
 * No counts, and no list of counts. "48 steps" tells a reader how much
 * happened and nothing about what; "read 12 files, ran 31 commands" is the
 * same list again in a sentence. So:
 *
 *   * While the reply streams (`live`), the agent's own latest words when the
 *     caller has them (`note`): "Working out the leg motion with a script."
 *   * Otherwise, while a step is still going — or, with `live`, while the
 *     reply is still streaming at all — the title is the LATEST step, present
 *     tense: "Reading index.ts…". The line moves as the agent does.
 *
 *     WHY `live` AND NOT JUST "IS A STEP RUNNING". Between one call's result
 *     and the next call, nothing is running for a beat while the model
 *     decides. Keyed on `running` alone, the title snapped to the end-of-turn
 *     summary for that beat and back again on the next call — a flicker on
 *     every step. A turn that is still going stays in the present tense.
 *   * After, what it did, counted kind by kind in the order each came up —
 *     "Read a file, ran 2 commands", as Claude does (Vinay, 2026-11-08).
 *     Skills come first: "Used 2 skills, ran 3 commands" (2026-12-24). A
 *     panel of one step is just that step — and when that one step failed,
 *     its whole row, status included: "Restarting with dev services — didn't
 *     finish" (Vinay, 2026-12-24, TASK-1259). So does a panel of nothing but
 *     skills that didn't open: "Using Ticket triage" alone would sound as if
 *     one had.
 *   * Then ", N waiting for you" when a step is held, because that one needs
 *     the reader to act.
 *
 * In a panel of two or more steps, a failed step is not raised here,
 * deliberately (Vinay, 2026-11-08). Agents routinely run a command that errors
 * and then try another way; a title reading "…, 1 didn't finish" over a reply
 * that worked is alarm about nothing. The failure is still marked, in words
 * and in the destructive tone, on its own row inside the panel — and the reply
 * itself says whether the job got done. When a lone failed step does reach the
 * title, it brings its words only, never a mark.
 *
 * Exported because the conversation folds several turns' steps into one panel
 * above the reply, and that panel's title has to come from the same words.
 */
export function stepsTitle(
  steps: readonly WorkspaceStep[],
  opts: { live?: boolean; note?: string | undefined } = {},
): string {
  if (steps.length === 0) return '';
  const waiting = steps.filter((s) => s.status === 'waiting').length;
  const running = [...steps].reverse().find((s) => s.status === 'running');
  // The agent's own words for what it is doing, while it does it. A hold
  // still outranks them: the turn is parked on the reader.
  if (opts.live === true && waiting === 0 && opts.note !== undefined) return opts.note;
  // A hold outranks "live": the turn is parked on the reader, not working.
  const current = running ?? (opts.live === true && waiting === 0 ? steps[steps.length - 1] : undefined);
  if (current !== undefined) return `${current.doing ?? baseText(current)}…`;
  if (steps.length === 1 && steps[0]!.status === 'failed') return steps[0]!.text;
  const base = steps.length === 1 && steps[0]!.skill === undefined ? baseText(steps[0]!) : summary(steps);
  // A comma, not an interpunct: it has to read as "and also" to somebody who
  // has never thought about typography.
  if (waiting > 0) return `${base}, ${waiting} waiting for you`;
  return base;
}

/** A row's words without the status suffix `shapeSteps` puts on it. */
function baseText(step: WorkspaceStep): string {
  const at = step.text.lastIndexOf(' — ');
  return step.status === 'done' || at === -1 ? step.text : step.text.slice(0, at);
}

/**
 * How each kind of step counts in the finished title, in Claude's register:
 * "Read a file, ran 2 commands". Lower case, because they are joined into one
 * sentence; the first part is capitalised by the caller.
 */
const COUNT_WORDS: Record<Exclude<StepKind, 'other'>, (n: number) => string> = {
  read: (n) => (n === 1 ? 'read a file' : `read ${n} files`),
  search: (n) => (n === 1 ? 'ran a search' : `ran ${n} searches`),
  command: (n) => (n === 1 ? 'ran a command' : `ran ${n} commands`),
  edit: (n) => (n === 1 ? 'edited a file' : `made ${n} edits`),
  web: (n) => (n === 1 ? 'searched the web' : `searched the web ${n} times`),
};

/** "Saved notes" reads "saved notes" mid-sentence; "Linear · Create issue" stays put. */
function midSentence(text: string): string {
  return /^[A-Z][a-z]/.test(text) && !text.includes(' · ') ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** Whether this step opened a skill. One that failed, was refused or waits didn't. */
export const isUsedSkill = (step: WorkspaceStep): step is WorkspaceStep & { skill: string } =>
  step.skill !== undefined && step.status === 'done';

/**
 * What the turn did: the skills it used, each counted once, then the rest
 * counted by kind in the order each kind first came up: "Used a skill, read a
 * file, ran 2 commands". A tool with no kind of its own names itself
 * when it is the only one of its sort ("Saved pelican bike"), however many
 * times it ran; several different ones become "used N tools".
 */
function summary(all: readonly WorkspaceStep[]): string {
  const used = new Set(all.filter(isUsedSkill).map((s) => s.skill)).size;
  const steps = all.filter((s) => s.skill === undefined && s.uncounted !== true);
  // Only skills that didn't open. One speaks for all: the one that waits, or the last, with how it ended.
  if (used === 0 && steps.length === 0) {
    const waiting = all.find((s) => s.status === 'waiting');
    return waiting === undefined ? all[all.length - 1]!.text : baseText(waiting);
  }
  const order: (StepKind | 'other')[] = [];
  const counts = new Map<StepKind | 'other', number>();
  for (const s of steps) {
    const k = s.kind ?? 'other';
    if (!counts.has(k)) order.push(k);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const others = steps.filter((s) => (s.kind ?? 'other') === 'other');
  const parts = order.map((k) => {
    const n = counts.get(k)!;
    if (k !== 'other') return COUNT_WORDS[k](n);
    const distinct = new Set(others.map(baseText));
    // One tool, however many times: its own words say more than a count.
    if (distinct.size === 1) return midSentence(baseText(others[0]!));
    return n === 1 ? 'used a tool' : `used ${n} tools`;
  });
  if (used > 0) parts.unshift(used === 1 ? 'used a skill' : `used ${used} skills`);
  const joined = parts.join(', ');
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

/**
 * Shape a turn's tool calls into the panel both paths render, or `null` when
 * the turn ran no tools at all.
 *
 * `null` rather than an empty panel: a turn that simply answered gets a plain
 * `agent` bubble, and an empty disclosure reading "0 steps" would be a control
 * that opens onto nothing.
 */
/**
 * Tool calls that are the runner's own plumbing, not something the agent did.
 *
 * `ToolSearch` is the Claude Agent SDK loading a deferred tool's schema before
 * the agent can call it ("ToolSearch: select:mcp__ax-sandbox-tools__show_visual").
 * The reader asked for a chart, not for the SDK to look one up, so the row is
 * noise — and it names wire identifiers we otherwise never show. Exact name
 * only: a connector's own `mcp__x__ToolSearch` is a real step and keeps its row.
 *
 * channel-slack keeps a twin (`PLUMBING_TOOL_NAMES` in
 * packages/channel-slack/src/turn.ts): there, neither the call nor its step
 * summary changes a reply's status line. Each package's tests read the other's
 * set from its source (channel-slack's turn.test.ts, this package's
 * workspace-steps.test.ts) and fail when the two differ, so a PR that touches
 * either side runs the comparison. Change them together, and keep each a
 * `new Set([...])` of quoted names (that's what the tests read).
 */
export const PLUMBING_TOOL_NAMES: ReadonlySet<string> = new Set(['ToolSearch']);

/**
 * What these did is under the reply. Not `memory_note`: a note the agent saved
 * by itself has no word there, so its step is all that tells of it.
 */
const MEMORY_TOOLS: ReadonlySet<string> = new Set(['memory_recall', 'memory_use', 'memory_forget', 'memory_fix']);

/** The name of one of AX's own tools, however the runner spells it. A connector's tool of the same name keeps its prefix. */
const ownTool = (name: string): string => name.replace(/^mcp__ax-(?:host|sandbox)-tools__/, '');

const isDoneMemory = (call: WorkspaceToolCall): boolean => call.status === 'done' && MEMORY_TOOLS.has(ownTool(call.name));

/** AX's own skills and connectors'. Nobody wrote those for the reader, and they have no page. */
const isBuiltInSkill = (id: string): boolean => /^[ac]x-/.test(id);

/**
 * Steps with no row and no count, unless one failed or waits for the reader:
 *
 *   * memories it found, fixed or forgot, which are shown under the reply. A
 *     refused or half-done change comes back as failed, so it keeps its row;
 *   * a skill that isn't a person's ({@link isBuiltInSkill}), and not while it
 *     opens either, so the live title keeps what it said before;
 *   * the offer of a skill, which has a card. That goes for one that failed
 *     too: the agent says so itself.
 */
function isHidden(call: WorkspaceToolCall): boolean {
  if (isDoneMemory(call)) return true;
  if (ownTool(call.name) === 'skill_propose') return call.status !== 'waiting' && call.status !== 'settled';
  return call.skill !== undefined && isBuiltInSkill(call.skill) && (call.status === 'done' || call.status === 'running');
}

/**
 * The calls with a memory step that has just finished as if it were still
 * going: for the end of a reply that is still being written. The title keeps
 * that step's words ("Searching memory…") until the agent does something else,
 * like it does for any other step. Without this it would fall back to the step
 * before it, or to nothing. Not while a step with a row still runs beside it,
 * or waits: the title is that one's.
 */
export function holdLastMemoryStep(calls: readonly WorkspaceToolCall[]): WorkspaceToolCall[] {
  const shown = calls.filter((call) => isDoneMemory(call) || !(isHidden(call) || PLUMBING_TOOL_NAMES.has(call.name)));
  const last = shown.at(-1);
  if (last === undefined || !isDoneMemory(last) || shown.some((call) => call.status === 'running' || call.status === 'waiting')) return [...calls];
  return calls.map((call) => (call === last ? { ...call, status: 'running' } : call));
}

export function shapeSteps(
  calls: readonly WorkspaceToolCall[],
  /**
   * TASK-744 — namespace → connector name for THIS user, so a connector
   * tool's row names its connector. Absent → connector tools are named by
   * their tool name alone, which is also the answer for an unknown namespace.
   */
  connectors?: ConnectorNames,
): WorkspaceStepPanel | null {
  const shown = calls.filter((call) => !PLUMBING_TOOL_NAMES.has(call.name));
  if (shown.length === 0) return null;
  const steps: WorkspaceStep[] = [];
  for (const call of shown) {
    const tool = stripMcpToolPrefix(call.name);
    // A connector tool or a phrase-carrying catalog tool is never a built-in,
    // whatever it is called: only the bare built-in names classify.
    const kind: StepKind =
      call.phrase === undefined && tool === call.name ? (KIND_BY_TOOL[tool] ?? 'other') : 'other';
    const words = builtinWords(tool, kind, call.detail);
    const name = words?.done ?? stepName(call, connectors);
    const doing = words?.doing ?? name;
    const detail =
      call.detail !== undefined && call.detail.length > 0 ? call.detail : undefined;
    // The words stay, ALONGSIDE the status — a colour is not a sentence, and a
    // reader who cannot see the difference between two greys still has to be
    // told what happened.
    const text = call.status === 'done' ? name : `${name} — ${STATUS_SUFFIX[call.status]}`;
    const intent = fenceLine(call.intent ?? null, STEP_INTENT_MAX_CHARS);
    const skill = call.skill !== undefined && !isBuiltInSkill(call.skill) ? call.skill : undefined;
    const hidden = isHidden(call);
    const uncounted = call.name === 'Skill' && skill === undefined && call.status !== 'done';
    steps.push({
      text,
      status: call.status,
      kind,
      doing,
      ...(detail !== undefined && skill === undefined && !hidden ? { detail } : {}),
      ...(intent !== null && intent.length > 0 ? { intent } : {}),
      ...(skill !== undefined ? { skill, ...skillWords(skillTitleFromId(skill), call.status) } : {}),
      ...(hidden ? { hidden } : {}),
      ...(uncounted ? { uncounted } : {}),
    });
  }
  return { label: stepsTitle(steps.filter((s) => s.hidden !== true)), steps };
}

/**
 * Fold a live `tool-use` frame into the calls seen so far.
 *
 * Returns a NEW array (React state), and is idempotent on the call id: a
 * replayed frame updates the row in place rather than adding a second one.
 * `sse-frames.ts` already drops duplicates at or below the seq cursor, so this
 * is the belt to that braces — the cost of being wrong here is a step list
 * that double-counts what the agent did.
 *
 * A fresh call starts `running`: the frame says it was CALLED, and nothing has
 * come back yet. That is the honest reading, and it is what makes a turn that
 * dies mid-tool show the step as running rather than silently as done.
 */
export function applyToolUse(
  calls: readonly WorkspaceToolCall[],
  frame: {
    toolCallId: string;
    toolName: string;
    activityPhrase?: string | undefined;
    /** Already through {@link stepDetail} — see {@link WorkspaceToolCall.detail}. */
    detail?: string | undefined;
    /** Already through {@link stepSkill}. */
    skill?: string | undefined;
  },
): WorkspaceToolCall[] {
  const next: WorkspaceToolCall = {
    id: frame.toolCallId,
    name: frame.toolName,
    phrase: frame.activityPhrase,
    detail: frame.detail,
    skill: frame.skill,
    status: 'running',
  };
  const at = calls.findIndex((c) => c.id === frame.toolCallId);
  if (at === -1) return [...calls, next];
  const merged = [...calls];
  // Keep the status already reached: a `tool-use` replayed after its result
  // must not walk the row back to `running`.
  merged[at] = { ...next, status: calls[at]!.status };
  return merged;
}

/**
 * Fold a live `tool-result` frame into the calls seen so far.
 *
 * A result for a call we never saw is DROPPED, not synthesized into a row:
 * with no `tool-use` there is no name, and an `Unnamed step` invented from a
 * frame we are missing half of claims more than we know. The seq gap that
 * would cause it is already surfaced as a lost-stream banner.
 *
 * SAY THE ASYMMETRY OUT LOUD: the reload path's `toolOutcomes` is built across
 * every turn before any of them is shaped, so it is order-independent and
 * would show that same call as finished. This is the one input where the two
 * normalizers can disagree. It is not reachable over a healthy wire — a result
 * always follows its own call, and `sse-frames.ts` refuses a stream with a
 * hole in it — so the honest reading of a result with no call is "we are
 * missing frames", which is a banner, not a row.
 *
 * The status ordering is the same one the deleted chat UI's
 * `tool-step-status.ts` used, held above failed — see
 * {@link WorkspaceStepStatus}. A held result arrives with `isError` omitted,
 * but a row carrying both must still read as waiting.
 */
export function applyToolResult(
  calls: readonly WorkspaceToolCall[],
  frame: { toolCallId: string; isError?: boolean | undefined; held?: boolean | undefined },
): WorkspaceToolCall[] {
  const at = calls.findIndex((c) => c.id === frame.toolCallId);
  if (at === -1) return [...calls];
  const status: WorkspaceStepStatus =
    frame.held === true ? 'waiting' : frame.isError === true ? 'failed' : 'done';
  const merged = [...calls];
  merged[at] = { ...calls[at]!, status };
  return merged;
}

/**
 * The holds still being asked about, read from the OPEN decisions of the
 * conversation being shaped. `null` when that read did not come back.
 */
export interface LiveHolds {
  /** `call.id` of every open decision — the tool_use id it was held under. */
  callIds: ReadonlySet<string>;
  /**
   * `call.name` of every open decision. Compared through `toolMatchName`, so
   * the `mcp__…__` prefix is ignored and a connector tool's two spellings
   * (`mcp__<ns>__x` on the transcript, `mcp.<ns>.x` on the decision) match.
   */
  toolNames: ReadonlySet<string>;
}

/**
 * Turn each held step whose question is no longer open into `settled`
 * (TASK-517).
 *
 * `held: true` is persisted on the tool_result at turn end and never
 * rewritten, so a step read back after the person answered still said
 * "— waiting for you", in the warning tone, with nothing left to press. The
 * transcript cannot know better; the decision store can.
 *
 * WHICH WAY IT FAILS, because the two mistakes are not equal. Telling someone
 * a live question is settled hides the one thing they need to act on;
 * telling them a settled one is still waiting is the old, visible annoyance.
 * So everything uncertain stays `waiting`:
 *
 *   * `live === null` — the decisions read failed or does not exist. Unknown
 *     is not "nothing is open".
 *   * The call id matches an open decision — the plain case.
 *   * The TOOL matches an open decision under any id. An identical call held
 *     twice collapses onto one decision row (TASK-254), which keeps the FIRST
 *     call's id, so the second hold's id matches nothing. Matching by name
 *     over-holds at worst — an older, answered hold of the same tool keeps
 *     reading "waiting" while a newer one genuinely is.
 */
export function settleHolds(
  calls: readonly WorkspaceToolCall[],
  live: LiveHolds | null,
): WorkspaceToolCall[] {
  if (live === null) return [...calls];
  const liveNames = new Set([...live.toolNames].map(toolMatchName));
  return calls.map((call) =>
    call.status === 'waiting' &&
    !live.callIds.has(call.id) &&
    !liveNames.has(toolMatchName(call.name))
      ? { ...call, status: 'settled' }
      : call,
  );
}

/**
 * The LIVE panel's answer to "which holds are still being asked about?"
 * (TASK-532), in the same {@link LiveHolds} shape the reload path hands
 * {@link settleHolds}. One function turns a hold into `settled`; this only
 * decides what to tell it.
 *
 * THE LIVE PATH CANNOT MATCH THE WAY RELOAD DOES. Reload matches an open
 * decision to its hold by the held call's id or tool name, read off the
 * decision row. The browser never sees either: `call` is dropped from the
 * browser's `Decision` and from the `decisionRaised` frame on purpose (see
 * `workspace-types.ts` — it is model-authored). What the browser DOES know is
 * how many decisions in this conversation are still open, so it asks the
 * coarser question: "is anything here still waiting on you?"
 *
 * A hold settles only when BOTH are true:
 *
 *   * nothing in the conversation is open (`openInConversation === 0`), and
 *   * the hold was WITNESSED — seen waiting while its conversation had an open
 *     decision (see {@link witnessHolds}).
 *
 * The second half is the race guard. A held result reaches the browser before
 * the queue re-read that brings its decision back, so for that moment the
 * conversation reads "nothing open" while the question is brand new. Without
 * the witness a fresh hold would flash "no longer waiting for you" — the one
 * mistake `settleHolds` is written never to make.
 *
 * WHICH WAY IT FAILS: toward waiting, as on reload. An unknown read
 * (`openInConversation === null`) settles nothing.
 *
 * WHERE THIS AND RELOAD DISAGREE, stated rather than implied away. Two holds
 * in one turn both keep waiting until BOTH are answered. That is coarser than
 * reload, not the same: reload matches each hold to its own decision, so with
 * two DIFFERENT tools held and one answered, reload reads the answered one as
 * settled while this still reads it as waiting — until the other is answered
 * too, or the turn ends and the thread is re-read. It errs toward waiting,
 * which is the permitted direction. The one forbidden-direction gap: two holds
 * raised at once, the first answered before the second's decision reaches the
 * queue — the second reads settled until that re-read lands.
 *
 * Pairing each hold with the `decisionRaised` frame that preceded it would be
 * exact, and is not done: an identical re-held call (TASK-254) raises NO
 * frame, so a hold can have no frame of its own, and pairing it with a
 * neighbour's answered one would settle a live question.
 */
export function liveStreamHolds(
  calls: readonly WorkspaceToolCall[],
  openInConversation: number | null,
  witnessed: ReadonlySet<string>,
): LiveHolds | null {
  if (openInConversation === null) return null;
  const stillAsked = calls.filter(
    (c) => c.status === 'waiting' && (openInConversation > 0 || !witnessed.has(c.id)),
  );
  return { callIds: new Set(stillAsked.map((c) => c.id)), toolNames: new Set() };
}

/**
 * Record every waiting call seen while its conversation had a question open —
 * the witness {@link liveStreamHolds} requires before it will settle one.
 * Returns `prev` itself when nothing new was seen, so a React state setter
 * handed this does not re-render for nothing.
 */
export function witnessHolds(
  calls: readonly WorkspaceToolCall[],
  openInConversation: number | null,
  prev: ReadonlySet<string>,
): ReadonlySet<string> {
  if (openInConversation === null || openInConversation === 0) return prev;
  const fresh = calls.filter((c) => c.status === 'waiting' && !prev.has(c.id));
  if (fresh.length === 0) return prev;
  return new Set([...prev, ...fresh.map((c) => c.id)]);
}
