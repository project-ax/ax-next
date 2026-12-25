// ---------------------------------------------------------------------------
// An open chat hears about skills that changed.
//
// The CLI lists the skills to the model once per chat, as an entry in the
// transcript. When it resumes a transcript with such an entry, it takes every
// skill it has now as told and lists none (`skill_listing`, CLI 2.1.119). So a
// chat would never hear of a skill saved since, and would go on offering a
// deleted one. A chat that went from the owner to an outsider would show the
// outsider's model the names and descriptions of the owner's own skills.
//
// So when a transcript is put back for a new sandbox, we compare the lists in it
// with the skills this turn has. If they say anything else, we take them all out,
// and the CLI writes one fresh list. That goes for a list from before a summary
// too: the model no longer sees it, but the CLI tells it where this file is. If they
// say the same, the transcript stays as it is, byte for byte: a list can take 48,000
// characters, and a new one costs part of the prompt cache.
//
// The host's copy of the transcript is the record. It gets the change at the end
// of the turn, when the next ship finds that the lines it holds are no longer the
// ones here and replaces them all at once. A turn that dies before that changed
// nothing, and the next sandbox does this again.
//
// The transcript's form is the CLI's own business, so anything we don't know for
// sure leaves it alone. The chat then goes on with the old list, and the log says
// why, in a code: never a name or a description. What we do rely on is measured on
// the real binary in `told-skills-real-sdk.e2e.test.ts`.
//
// On an outsider's turn, privacy comes before that: no list from an earlier turn
// may reach their model, whatever goes wrong. In doubt the CLI gets a stand-in, the
// same transcript with every list emptied where it is, and the model hears of no
// skills in that turn. If even that fails, the turn starts without a history. The
// record stays as it was either way (`Restored`), so the owner finds all of it again.
//
// Only the lists are taken out. A skill the agent opened earlier in the chat is
// part of the conversation, and stays in it, on an outsider's turn too.
// ---------------------------------------------------------------------------

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { loadAsWritten, splitSkillMd } from '@ax/skills-parser';
import type { Restored } from './jsonl-transcript-source.js';
import { buildSkillListingEnv } from './skill-listing-env.js';

/** A skill this turn has. Without a description when we can't tell which one the CLI will show. */
export interface GivenSkill {
  name: string;
  description?: string;
}

/**
 * The CLI's own skills that it lists beside ours, even beside one of ours with the same
 * name, and what it says about each (2.1.119). The test on the real CLI compares them.
 */
export const CLI_SKILLS: ReadonlyMap<string, string> = new Map([
  [
    'fewer-permission-prompts',
    'Scan your transcripts for common read-only Bash and MCP tool calls, then add a prioritized allowlist to project .claude/settings.json to reduce permission prompts.',
  ],
  ['init', 'Initialize a new CLAUDE.md file with codebase documentation'],
  [
    'keybindings-help',
    'Use when the user wants to customize keyboard shortcuts, rebind keys, add chord bindings, or modify ~/.claude/keybindings.json. Examples: "rebind ctrl+s", "add a chord shortcut", "change the submit key", "customize keybindings".',
  ],
  ['review', 'Review a pull request'],
  ['security-review', 'Complete a security review of the pending changes on the current branch'],
  ['simplify', 'Review changed code for reuse, quality, and efficiency, then fix any issues found.'],
  [
    'update-config',
    'Use this skill to configure the Claude Code harness via settings.json. Automated behaviors ("from now on when X", "each time X", "whenever X", "before/after X") require hooks configured in settings.json - the harness executes these, not Claude, so memory/preferences cannot fulfill them. Also use for: permissions ("allow X", "add permission", "move permission to"), env vars ("set X=Y"), hook troubleshooting, or any changes to settings.json/settings.local.json files. Examples: "allow npm commands", "add bq permission to global settings", "move permission to user settings", "set DEBUG=true", "when claude stops show X". For simple settings like theme/model, suggest the /config command.',
  ],
]);

/** Why no list could be taken out. */
export type Doubt =
  | 'skills-unreadable'
  | 'unreadable-line'
  | 'unknown-list'
  | 'broken-chain'
  | 'two-starts'
  | 'other-reference'
  | 'cannot-relink'
  | 'too-long'
  | 'failed';

/**
 * The most we rewrite. The host takes a changed transcript only as a whole, in one
 * request of at most 100 MiB. It would refuse a bigger one at the end of this turn and
 * of every later one, and the chat would lose them all. The rest is room for the turn.
 */
const MAX_BYTES = 50 * 1024 * 1024;

/**
 * `bytes`, ready for the CLI to resume: without its lists of skills if they are
 * out of date. Only throws on an outsider's turn, and only if nothing else keeps an
 * old list from their model: the turn then starts without a history.
 */
export async function keepSkillListCurrent(
  bytes: Buffer,
  turn: { configDir: string; outsider: boolean },
): Promise<Restored> {
  let doubt: Doubt;
  try {
    // Most of the work is for a transcript that has a list.
    if (!bytes.includes('"skill_listing"')) return { transcript: bytes };
    const skills = await readGivenSkills(turn.configDir).catch(() => undefined);
    const answer = skills === undefined ? 'skills-unreadable' : withoutOldLists(bytes, skills, turn.outsider);
    if (typeof answer !== 'string') return { transcript: answer };
    doubt = answer;
  } catch {
    doubt = 'failed';
  }
  if (!turn.outsider) {
    log('old_skill_list_kept', doubt);
    return { transcript: bytes };
  }
  let standIn: Buffer;
  try {
    standIn = withEmptyLists(bytes);
  } catch {
    log('old_transcript_held_back', doubt);
    // Never the bytes as they are. The error that got us here can quote them, so it stays here.
    throw new Error('No transcript without the old lists of skills.');
  }
  log('old_skill_list_blanked', doubt);
  return { standIn };
}

function log(event: string, code: Doubt): void {
  process.stderr.write(`${JSON.stringify({ event, code })}\n`);
}

/** The skills in `<configDir>/skills`, as the CLI will list them. Throws if the folder can't be read. */
export async function readGivenSkills(configDir: string): Promise<GivenSkill[]> {
  const skillsDir = path.join(configDir, 'skills');
  const folders = await fs.readdir(skillsDir, { withFileTypes: true }).catch(absent);
  const skills = await Promise.all(
    (folders ?? []).filter((f) => f.isDirectory()).map(async ({ name }): Promise<GivenSkill[]> => {
      const text = await fs.readFile(path.join(skillsDir, name, 'SKILL.md'), 'utf8').catch(absent);
      if (text === undefined) return [];
      const description = descriptionIn(text);
      return [description === undefined ? { name } : { name, description }];
    }),
  );
  return skills.flat();
}

function absent(err: unknown): undefined {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
}

/**
 * Every SKILL.md comes from `buildSkillMd`, which quotes the description. Without one
 * the CLI shows some other text, and a number it writes its own way.
 */
function descriptionIn(skillMd: string): string | undefined {
  const parts = splitSkillMd(skillMd);
  if (parts === null) return undefined;
  const { description } = (loadAsWritten(parts.manifestYaml) ?? {}) as { description?: unknown };
  return typeof description === 'string' && description.trim() !== '' ? description.trim() : undefined;
}

/** One line of the transcript, with what we need to know of it. */
interface Line {
  raw: Buffer;
  /** The entry's own id. The CLI's notes to itself have none. */
  id: string | undefined;
  parent: string | null | undefined;
  /** Something a person or the model said, or a tool's answer. */
  isMessage: boolean;
  /** Part of the conversation: what an entry can come after. */
  isLinked: boolean;
  /** A helper's conversation, which the main one doesn't show. */
  isSide: boolean;
  /** Where the CLI summarized everything before it. */
  isBoundary: boolean;
  /** The part of the old conversation that a boundary kept, from its last entry back to its first. */
  keptPart: { last: unknown; first: unknown } | undefined;
  isList: boolean;
  /** A list's text. */
  list: unknown;
}

/** Each line of the transcript, with its line break. */
function* linesOf(bytes: Buffer): Generator<Buffer, void, undefined> {
  for (let start = 0; start < bytes.length; ) {
    const newline = bytes.indexOf(0x0a, start);
    const end = newline === -1 ? bytes.length : newline + 1;
    yield bytes.subarray(start, end);
    start = end;
  }
}

/** What an entry needs to keep its place in the conversation. None of it reaches the model. */
const PLACE = new Set(['parentUuid', 'logicalParentUuid', 'isSidechain', 'agentId', 'type', 'uuid', 'timestamp', 'sessionId']);

/**
 * The transcript line for line, with nothing in a list but its place. A line we
 * can't read is emptied too: the CLI can find a list in one that JSON.parse refuses,
 * such as an entry with something after it, or one over two lines.
 *
 * The CLI shows nothing for a list without text, and lists no skills beside it.
 */
export function withEmptyLists(bytes: Buffer): Buffer {
  const lines: Buffer[] = [];
  for (const raw of linesOf(bytes)) {
    const line = readLine(raw);
    if (line !== undefined && !line.isList) {
      lines.push(raw);
      continue;
    }
    const entry = line === undefined ? {} : (JSON.parse(raw.toString('utf8')) as Record<string, unknown>);
    const place = Object.entries(entry).flatMap(([key, value]) =>
      key === 'attachment' ? [[key, { type: 'skill_listing', content: '' }]] : PLACE.has(key) ? [[key, value]] : [],
    );
    lines.push(Buffer.from(JSON.stringify(Object.fromEntries(place)) + (raw.at(-1) === 0x0a ? '\n' : '')));
  }
  return Buffer.concat(lines);
}

/**
 * The transcript without its lists of skills, or `bytes` itself when they say what
 * `skills` says, or why we can't tell. With `strict`, a list only says the same if
 * we know that it does.
 */
export function withoutOldLists(bytes: Buffer, skills: readonly GivenSkill[], strict = false): Buffer | Doubt {
  const lines: Line[] = [];
  for (const raw of linesOf(bytes)) {
    const line = readLine(raw);
    if (line === undefined) return 'unreadable-line';
    lines.push(line);
  }
  const lists = lines.filter((l) => l.isList);
  if (lists.length === 0) return bytes;

  const given = new Map(skills.map((s) => [s.name, s]));
  /** The skills of this turn that each list tells of. */
  const told = new Map<Line, string[]>();
  let isOld = false;
  for (const line of lists) {
    const entries = typeof line.id === 'string' && line.parent !== undefined ? entriesIn(line.list, skills) : undefined;
    if (entries === undefined) return 'unknown-list';
    const current = upToDate(entries, given, strict);
    told.set(line, current.map((e) => e.name));
    const others = entries.filter((e) => !current.includes(e));
    // One entry of each of the CLI's names is its own, and a second one was ours. But a
    // later list can have ours alone, so with `strict` it also has to say what the CLI says.
    isOld ||= others.some(
      ({ name, text }, i) =>
        !CLI_SKILLS.has(name) ||
        others.findIndex((o) => o.name === name) !== i ||
        (strict && text !== CLI_SKILLS.get(name)),
    );
  }
  // An entry written again after a summary has the id it had. The later one counts, as it does for the CLI.
  const byId = new Map(lines.flatMap((l) => (l.id === undefined ? [] : [[l.id, l] as const])));
  const conversation = whatTheModelSees(lines, byId);
  if (typeof conversation === 'string') return conversation;
  const seen = lists.filter((l) => conversation.has(l));
  // With no list in sight, the CLI writes one anyway.
  if (seen.length > 0) {
    const names = new Set(seen.flatMap((l) => told.get(l)!));
    isOld ||= [...given.keys()].some((name) => !names.has(name));
  }
  if (!isOld) return bytes;

  if (bytes.length > MAX_BYTES) return 'too-long';
  return withoutLines(lines, new Map(lists.map((l) => [l.id!, l.parent!])));
}

function readLine(raw: Buffer): Line | undefined {
  let entry: unknown;
  try {
    entry = JSON.parse(raw.toString('utf8'));
  } catch {
    return undefined;
  }
  if (!isRecord(entry)) return undefined;
  const { type, uuid, parentUuid, attachment } = entry;
  const isList = type === 'attachment' && isRecord(attachment) && attachment['type'] === 'skill_listing';
  const isBoundary = type === 'system' && entry['subtype'] === 'compact_boundary';
  const metadata = isBoundary ? entry['compactMetadata'] : undefined;
  const kept = isRecord(metadata) ? metadata['preservedSegment'] : undefined;
  const isMessage = type === 'user' || type === 'assistant';
  const id = typeof uuid === 'string' ? uuid : undefined;
  return {
    raw,
    id,
    parent: typeof parentUuid === 'string' || parentUuid === null ? parentUuid : undefined,
    isMessage,
    isLinked: id !== undefined && (isMessage || type === 'attachment' || type === 'system'),
    isSide: entry['isSidechain'] === true,
    isBoundary,
    keptPart: isRecord(kept) ? { last: kept['tailUuid'], first: kept['headUuid'] } : undefined,
    isList,
    list: isList ? (attachment as Record<string, unknown>)['content'] : undefined,
  };
}

/** The entries the CLI will build the model's history from: the last message, and back from there. */
function whatTheModelSees(lines: Line[], byId: Map<string, Line>): Set<Line> | Doubt {
  const main = lines.filter((l) => l.isLinked && !l.isSide);
  const starts = new Set(main.filter((l) => l.parent === null && !l.isBoundary).map((l) => l.id));
  if (starts.size > 1) return 'two-starts';

  /** From `id` up to the start of the conversation, or to `until`. Undefined if it doesn't get there. */
  const back = (id: unknown, until: (line: Line) => boolean): Line[] | undefined => {
    const way = new Set<Line>();
    for (let at = typeof id === 'string' ? byId.get(id) : undefined; at !== undefined && !way.has(at); ) {
      way.add(at);
      if (until(at) || at.parent === null) return [...way];
      at = at.parent === undefined ? undefined : byId.get(at.parent);
    }
    return undefined;
  };
  // Entries after the last message, such as a list nobody answered, aren't in the history.
  let last = back(main.at(-1)?.id, (l) => l.isMessage)?.at(-1);
  // The host can drop a message, and then what came after it has no parent.
  if (last?.isMessage !== true) last = main.findLast((l) => l.isMessage);
  if (last === undefined) return new Set();
  const { keptPart } = lines.findLast((l) => l.isBoundary) ?? {};
  const history = back(last.id, () => false);
  const kept = keptPart === undefined ? [] : back(keptPart.last, (l) => l.id === keptPart.first);
  return history === undefined || kept === undefined ? 'broken-chain' : new Set([...history, ...kept]);
}

interface ListEntry {
  name: string;
  /** What it says about the skill. Undefined when there is only the name. */
  text: string | undefined;
}

/** The rest of an entry: up to the next line that can start one. */
const REST_OF_ENTRY = /^[^\n]*(?:\n(?!- \S+?(?:: |\n|$))[^\n]*)*/;

/**
 * A list's entries, or undefined if it isn't in the form we know.
 *
 * A line of a description can look like the next entry. So one of ours is taken as a
 * whole where it stands as it is today. An older one may come out with too much, or in
 * parts. A part can be the bare name of a skill of today, or an entry with something
 * after its name that isn't a description: `upToDate` has to tell those from today's.
 */
function entriesIn(list: unknown, skills: readonly GivenSkill[]): ListEntry[] | undefined {
  if (typeof list !== 'string') return undefined;
  const ours = skills.filter((s) => s.description !== undefined).map((s) => [`- ${s.name}: ${shown(s)}`, s.name] as const);
  const entries: ListEntry[] = [];
  for (let rest = list; rest !== ''; ) {
    const [start, name] =
      ours.find(([entry]) => rest.startsWith(entry)) ?? /^- (\S+?)(?=: |\n|$)/.exec(rest) ?? [];
    if (start === undefined || name === undefined) return undefined;
    // Today's description can be the first lines of the older one. Then more follows here.
    const length = start.length + REST_OF_ENTRY.exec(rest.slice(start.length))![0].length;
    const after = rest.slice(`- ${name}`.length, length);
    // Without `: ` it starts with a line break, which no description does.
    entries.push({ name, text: after === '' ? undefined : after.replace(/^: /, '') });
    rest = rest.slice(length + 1);
  }
  return entries;
}

/** The CLI shows at most 1,536 characters of a description. */
function shown({ description }: GivenSkill): string | undefined {
  return description !== undefined && description.length > 1536 ? `${description.slice(0, 1535)}…` : description;
}

/**
 * The CLI cuts descriptions shorter, or leaves them out, when the list is too long for its
 * room. It counts in columns, of which a character takes two at most, so it never does
 * that to a list of this length.
 */
const NEVER_CUT = Number(buildSkillListingEnv()['SLASH_COMMAND_TOOL_CHAR_BUDGET']) / 2;

/** The entries of a list that say what the skill says now. */
function upToDate(entries: ListEntry[], given: Map<string, GivenSkill>, strict: boolean): ListEntry[] {
  const now = (name: string): string | undefined => shown(given.get(name) ?? { name });
  const length = entries.reduce((sum, { name, text }) => sum + `- ${name}: ${now(name) ?? text ?? ''}\n`.length, 0);
  return entries.filter(({ name, text }) => {
    if (!given.has(name)) return false;
    const description = now(name);
    if (description === undefined) return !strict;
    if (text === description) return true;
    if (length <= NEVER_CUT) return false;
    return text === undefined || (text.endsWith('…') && description.startsWith(text.slice(0, -1)));
  });
}

/** The transcript without the entries in `gone`, which has the parent of each. */
function withoutLines(lines: Line[], gone: Map<string, string | null>): Buffer | Doubt {
  /** The nearest entry before `id` that stays. */
  const before = (id: string): string | null | undefined => {
    let at: string | null | undefined = id;
    for (let steps = 0; typeof at === 'string' && gone.has(at); steps += 1) {
      if (steps > gone.size) return undefined;
      at = gone.get(at);
    }
    return at;
  };
  const kept: Buffer[] = [];
  for (const line of lines) {
    if (line.isList) continue;
    let text = line.raw.toString('utf8');
    if (![...gone.keys()].some((id) => text.includes(id))) {
      kept.push(line.raw);
      continue;
    }
    // `logicalParentUuid` is a boundary's parent: the last entry before the summary.
    for (const key of ['parentUuid', 'logicalParentUuid']) {
      const old = (JSON.parse(text) as Record<string, unknown>)[key];
      if (typeof old !== 'string' || !gone.has(old)) continue;
      const parent = before(old);
      if (parent === undefined) return 'cannot-relink';
      // In the text itself, so that the rest of the line stays as the CLI wrote it.
      text = text.replace(`"${key}":"${old}"`, () => `"${key}":${JSON.stringify(parent)}`);
      if ((JSON.parse(text) as Record<string, unknown>)[key] !== parent) return 'cannot-relink';
    }
    if (pointsAt(JSON.parse(text), gone)) return 'other-reference';
    kept.push(Buffer.from(text, 'utf8'));
  }
  return Buffer.concat(kept);
}

/** Where an entry keeps what was said and done. An id in there is just text. */
const CONTENT = new Set(['message', 'attachment', 'toolUseResult', 'content', 'lastPrompt']);

function pointsAt(value: unknown, gone: Map<string, unknown>): boolean {
  if (typeof value === 'string') return gone.has(value);
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, inner]) => !CONTENT.has(key) && pointsAt(inner, gone));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
