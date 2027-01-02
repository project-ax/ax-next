import { PluginError } from '@ax/core';
import { withoutHiddenCharacters } from '@ax/core/surface-text';

import type { MemoryAccess } from './access.js';
import { readsAsSpeaker } from './audience.js';
import { factsPath, subjectSlug, type FactsPath } from './export-paths.js';
import {
  isForgotten,
  rementionedSlotRows,
  retractedRementionRows,
  selectProfileRows,
} from './profile.js';
import { storedSubject } from './member-names.js';
import { escapeStatementText, formatDay, renderNotedAt } from './render.js';
import { SLOTS } from './slots.js';
import { PLUGIN_NAME } from './plugin-name.js';
import { replacedCopiesOfForgotten } from './twins.js';

export interface ExportFact {
  id: string;
  about: string;
  relation: string;
  value: string;
  when: string;
  until?: string;
  closedBy?: string;
  slot?: string;
  provenance: string;
  conversationId?: string;
  kind?: string;
  recordedAt: string;
  /**
   * The engine's never-true bit: a person said this row was NEVER right.
   * Such a row is dropped from every export file — see `buildFactsExport`.
   */
  neverTrue?: boolean;
  /**
   * Who spoke the source turn (TASK-648). Read only by the profile pick and
   * the hide rule of Recent (TASK-646), the journals and the subject pages
   * (TASK-655), all through `profile.ts`: an extracted row
   * from the person's own turn can bring back a value they retracted.
   * Anything but `'user'` counts as not the person.
   */
  sourceRole?: string;
  /**
   * Whose the row is and who could see it, as a scan says it. For the notes
   * kept of an erased row (`forgotten-notes.ts`): never rendered.
   */
  ownerUserId?: string;
  audience?: string;
}

const PROVENANCES = new Set(['extracted', 'agent', 'human']);
const USER_SUBJECT = /^user:.+/;
const SLOT_SET = new Set<string>(SLOTS);
const UNBOUNDED = Number.POSITIVE_INFINITY;
const NO_LABELS: ReadonlyMap<string, string> = new Map();

function invalidReturn(message: string): PluginError {
  return new PluginError({
    code: 'invalid-return',
    plugin: PLUGIN_NAME,
    message,
  });
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function isParseableInstant(v: string): boolean {
  return Number.isFinite(Date.parse(v));
}

function validateRow(row: ExportFact, index: number): void {
  const bad = (field: string): PluginError =>
    invalidReturn(`scan row ${index}: ${field} is missing or unreadable`);
  if (row === null || typeof row !== 'object') throw bad('row');
  if (!isNonEmptyString(row.id)) throw bad('id');
  if (!isNonEmptyString(row.about)) throw bad('about');
  if (!isNonEmptyString(row.relation)) throw bad('relation');
  if (!isNonEmptyString(row.value)) throw bad('value');
  if (!isNonEmptyString(row.when) || !isParseableInstant(row.when)) throw bad('when');
  if (!isNonEmptyString(row.recordedAt) || !isParseableInstant(row.recordedAt)) {
    throw bad('recordedAt');
  }
  if (row.until !== undefined && (!isNonEmptyString(row.until) || !isParseableInstant(row.until))) {
    throw bad('until');
  }
  if (row.closedBy !== undefined && !isNonEmptyString(row.closedBy)) throw bad('closedBy');
  if (row.slot !== undefined && !isNonEmptyString(row.slot)) throw bad('slot');
  if (row.conversationId !== undefined && typeof row.conversationId !== 'string') {
    throw bad('conversationId');
  }
  if (!isNonEmptyString(row.provenance) || !PROVENANCES.has(row.provenance)) {
    throw bad('provenance');
  }
  if (row.neverTrue !== undefined && typeof row.neverTrue !== 'boolean') throw bad('neverTrue');
}

/**
 * Refuses, by code (`invalid-return`), a scan holding a row the export can't
 * read, so no partial export is built. {@link buildFactsExport} runs it, and so
 * does the exporter, before it reads any row's subject for a label.
 */
export function validateExportRows(scanned: readonly ExportFact[]): void {
  scanned.forEach(validateRow);
}

/** How a subject reads in the export, made safe to write. */
type SubjectText = (about: string) => string;

/**
 * How a subject reads in the export: its label when it has one (a member's
 * name, or "a teammate", TASK-1213), else the subject as written, unless that is
 * plain `you` on an agent whose memory is shared ({@link storedSubject}). Escaped
 * like any statement text either way: a label is account-holder text.
 *
 * It goes by the agent alone and not by the turn that wrote the file: every
 * session of the agent reads the same one.
 */
function subjectTextIn(access: MemoryAccess, labels: ReadonlyMap<string, string>): SubjectText {
  return (about) => escapeStatementText(labels.get(about) ?? storedSubject(about, isShared(access)), UNBOUNDED);
}

const isShared = (access: MemoryAccess): boolean => access.visibility === 'team';

/**
 * What was written, as the search compares it: without any character that nobody
 * sees. Files from before `escapeStatementText` left those out still hold them,
 * with the spaces around them. Alike is enough: a file deleted for nothing is
 * written again, and an erased value must not stay.
 */
function asCompared(written: string): string {
  const seen = withoutHiddenCharacters(written);
  return seen === written ? written : seen.replace(/ {2,}/g, ' ').replace(/ $/gm, '');
}

/** U+FEFF is white space to a pattern, so files from before have a space where it was. */
const formsOf = (value: string): string[] =>
  value.includes('\ufeff') ? [value, value.replaceAll('\ufeff', ' ')] : [value];

/** Values as the export writes them, prepared once for any number of files. */
export interface ExportedValues {
  /** As {@link asCompared} leaves them. */
  written: ReadonlySet<string>;
  /** One has only characters that nobody sees. A file from before may hold it, so each with such a character counts. */
  unseen: boolean;
  /** How long they are: nothing of another length is worth cutting out of a line. */
  lengths: ReadonlySet<number>;
  longest: number;
}

export function asExported(values: readonly string[]): ExportedValues {
  const written = new Set<string>();
  const lengths = new Set<number>();
  let unseen = false;
  let longest = 0;
  for (const value of values.flatMap(formsOf)) {
    const text = asCompared(escapeStatementText(value, UNBOUNDED));
    if (text === '') {
      unseen ||= value.trim() !== '';
      continue;
    }
    written.add(text);
    lengths.add(text.length);
    longest = Math.max(longest, text.length);
  }
  return { written, unseen, lengths, longest };
}

/** What one file may cost to search: about 1 for a place a piece starts at, 1 for a piece looked at and 1 for a character cut out. */
export const SEARCH_WORK_LIMIT = 16_000_000;

/**
 * Whether an exported file holds one of these values: a line has it as written,
 * after `· ` or `: ` and up to the end of the line or ` (`. So "5" is not found
 * in "15 people". The erase goes by this to delete a file (`export-volume.ts`).
 *
 * The line is cut at those places and each piece looked up, so that the time
 * doesn't grow with the number of values: every memory forgotten before the
 * first sweep comes due at once.
 *
 * The words come from memories, and some make a line that cuts into millions of
 * pieces, which would hold the host up. So one file gets a fixed amount of work.
 * Past it the answer is yes: the file is then deleted and written again at the
 * next change or session, while a no could leave an erased value in it.
 *
 * Hidden characters count for nothing here ({@link asCompared}), so that a file
 * from before they were left out is searched as well.
 *
 * The line forms are {@link statementLine}'s and the profile's in
 * {@link buildProfile}. Change one of them and this has to change with it, or
 * an erased value stays in the files.
 */
export function searchExport(text: string, values: ExportedValues): { held: boolean; work: number } {
  let work = 0;
  const compared = asCompared(text);
  if (values.unseen && compared !== text) return { held: true, work };
  if (values.written.size === 0) return { held: false, work };
  for (const line of compared.split('\n')) {
    // Where a piece may end. Found once: looking again from each start would be uncounted work.
    const ends: number[] = [];
    for (let at = line.indexOf(' ('); at >= 0; at = line.indexOf(' (', at + 1)) ends.push(at);
    ends.push(line.length);
    for (const before of ['· ', ': ']) {
      let first = 0;
      for (let at = line.indexOf(before); at >= 0; at = line.indexOf(before, at + 1)) {
        work += 1;
        if (work > SEARCH_WORK_LIMIT) return { held: true, work };
        const start = at + before.length;
        while (ends[first]! < start) first += 1;
        for (let i = first; i < ends.length; i += 1) {
          const length = ends[i]! - start;
          if (length > values.longest) break;
          const cut = values.lengths.has(length);
          work += cut ? 1 + length : 1;
          if (work > SEARCH_WORK_LIMIT) return { held: true, work };
          if (cut && values.written.has(line.slice(start, ends[i]))) return { held: true, work };
        }
      }
    }
  }
  return { held: false, work };
}

export function holdsAny(text: string, values: ExportedValues): boolean {
  return searchExport(text, values).held;
}

function statementLine(row: ExportFact, subjectText?: SubjectText): string {
  const parts = [formatDay(row.when)!];
  if (subjectText !== undefined) parts.push(subjectText(row.about));
  parts.push(
    escapeStatementText(row.relation, UNBOUNDED),
    escapeStatementText(row.value, UNBOUNDED),
  );
  let line = `- ${parts.join(' · ')}`;
  if (row.until !== undefined) {
    // Dated ahead, and corrected before that day: it never held. "Until" a day to come would say that it still does.
    const hasHeld = Date.parse(row.until) > Date.parse(row.when);
    line += hasHeld ? ` (until ${formatDay(row.until)!})` : ' (replaced)';
  }
  return line;
}

function dedup(lines: Iterable<string>): string[] {
  return [...new Set(lines)];
}

function byWhenThenId(a: ExportFact, b: ExportFact): number {
  return a.when < b.when ? -1 : a.when > b.when ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function monthOf(row: ExportFact): string {
  return new Date(row.recordedAt).toISOString().slice(0, 7);
}

function buildProfile(
  rows: readonly ExportFact[],
  withheld: readonly ExportFact[],
  access: MemoryAccess,
  subjectText: SubjectText,
): string {
  const active = rows.filter(
    (r) => r.until === undefined && r.slot !== undefined && SLOT_SET.has(r.slot),
  );
  let out = '# Profile\n\n';
  // Closed rows ride along as history so the pick can tell a re-mention of a
  // replaced value from a genuinely newer one (TASK-602). Withheld rows are
  // not exported, but they ride along here too: a value the person said was
  // never right, said again in chat, is a re-mention (TASK-633). History only
  // — a closed row is never a candidate, so none of them is rendered.
  const closed = [...rows.filter((r) => r.until !== undefined), ...withheld];
  const renderGroup = (group: readonly ExportFact[]): string[] =>
    selectProfileRows(
      group,
      SLOTS.length,
      closed.filter((r) => group.some((g) => g.about === r.about)),
    ).map(
      (row) =>
        `- ${escapeStatementText(row.slot!, UNBOUNDED)}: ${escapeStatementText(row.value, UNBOUNDED)}${renderNotedAt(row.when)}`,
    );
  if (access.visibility === 'personal') {
    const own = active.filter((r) => r.about === `user:${access.userId}`);
    out += dedup(renderGroup(own)).join('\n');
  } else {
    const subjects = [...new Set(active.filter((r) => USER_SUBJECT.test(r.about)).map((r) => r.about))].sort();
    const sections: string[] = [];
    for (const subject of subjects) {
      const lines = dedup(renderGroup(active.filter((r) => r.about === subject)));
      if (lines.length === 0) continue;
      sections.push(`## ${subjectText(subject)}\n\n${lines.join('\n')}`);
    }
    out += sections.join('\n\n');
  }
  return out.endsWith('\n') ? out : `${out}\n`;
}

function buildRecent(rows: readonly ExportFact[], subjectText: SubjectText): string {
  let out = '# Recent\n\n';
  const groups = new Map<string, ExportFact[]>();
  for (const row of rows) {
    if (row.conversationId === undefined || row.conversationId === '') continue;
    const list = groups.get(row.conversationId);
    if (list === undefined) groups.set(row.conversationId, [row]);
    else list.push(row);
  }
  const ranked = [...groups.entries()]
    .map(([conversationId, list]) => ({
      conversationId,
      list,
      newest: list.reduce((a, b) => (a.recordedAt > b.recordedAt ? a : b)),
    }))
    .sort(
      (a, b) =>
        b.newest.recordedAt.localeCompare(a.newest.recordedAt) ||
        a.conversationId.localeCompare(b.conversationId),
    )
    .slice(0, 3);
  const sections: string[] = [];
  for (const group of ranked) {
    const top = [...group.list]
      .sort(
        (a, b) =>
          b.recordedAt.localeCompare(a.recordedAt) || b.id.localeCompare(a.id),
      )
      .slice(0, 3);
    const lines = dedup(top.map((row) => statementLine(row, subjectText)));
    sections.push(
      `## ${formatDay(group.newest.recordedAt)!}\n\n${lines.join('\n')}`,
    );
  }
  out += sections.join('\n\n');
  return out.endsWith('\n') ? out : `${out}\n`;
}

/**
 * The export's files, from a whole-store scan.
 *
 * `labels` says how a member's key reads (TASK-1213): `memberLabels`' answer
 * for this pass, a name or "a teammate". It is printed wherever the export
 * would print the key: team Profile headings, user-journal headings and
 * Recent lines. A key with no label prints as written, so a Just-me agent's
 * export (no labels) is unchanged. Sort orders and file paths stay keyed by
 * the subject itself, so a rename never moves a section. On a shared agent a
 * page about a stored `you` has its subject's hash for a name.
 */
export function buildFactsExport(
  scanned: readonly ExportFact[],
  access: MemoryAccess,
  labels: ReadonlyMap<string, string> = NO_LABELS,
): Map<FactsPath, string> {
  validateExportRows(scanned);
  // Two kinds of row are withheld from every export file — profile, recent,
  // journals, subject pages — because the agent can read them all:
  // - one a person said was NEVER right: it is not a past truth, so it must
  //   not answer "what did I say in March" (TASK-624);
  // - one a person FORGOT: they asked for it to be gone, and a dated
  //   "(until …)" line is not gone. That takes the older REPLACED rows
  //   holding the same value with it ("Seattle (until …)", from before
  //   Boston). Decided here on each build, so an Undo brings them back.
  // Dropped once, here, before any file is built. Any other REPLACED row
  // stays: it was once true, and nobody asked for it to go. The profile still
  // reads the withheld rows as history (never renders them), so a never-right
  // value said again in chat cannot win back its slot (TASK-633).
  const replacedCopies = replacedCopiesOfForgotten(scanned);
  const isWithheld = (row: ExportFact): boolean =>
    row.neverTrue === true || isForgotten(row) || replacedCopies.has(row);
  const rows = scanned.filter((row) => !isWithheld(row));
  const withheld = scanned.filter(isWithheld);
  // Recent offers what is current, so it hides what `memory:recall`'s active
  // read hides, decided by the same predicate: a re-mention of a value the
  // person said was never right (TASK-639 ruling, applied here by TASK-646),
  // or of one a higher-provenance row replaced. The scan is the whole store,
  // so every chain is in it.
  // Journals and subject pages are the record of what was said, so a
  // re-mention of a REPLACED value stays there. A RETRACTED value does not:
  // one rule everywhere (TASK-655 ruling, "yes, everywhere") — hidden unless
  // the person restated it (their own edit, or their own chat message,
  // TASK-648). It judges closed rows too (TASK-657): a hidden re-mention that
  // something newer superseded stays hidden instead of coming back as a
  // closed "(until …)" line.
  const hiddenFromRecord = retractedRementionRows(rows, withheld);
  // Recent shows closed rows as well, so it hides that set too.
  const hiddenFromRecent = new Set([...rementionedSlotRows(rows, withheld), ...hiddenFromRecord]);

  const subjectText = subjectTextIn(access, labels);
  const out = new Map<FactsPath, string>();
  out.set(factsPath({ kind: 'profile' }), buildProfile(rows, withheld, access, subjectText));
  out.set(
    factsPath({ kind: 'recent' }),
    buildRecent(
      rows.filter((row) => !hiddenFromRecent.has(row)),
      subjectText,
    ),
  );

  const userJournals = new Map<string, ExportFact[]>();
  const assistantJournals = new Map<string, ExportFact[]>();
  const subjects = new Map<string, ExportFact[]>();
  const push = (map: Map<string, ExportFact[]>, key: string, row: ExportFact) => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [row]);
    else list.push(row);
  };
  for (const row of rows) {
    if (hiddenFromRecord.has(row)) continue;
    if (USER_SUBJECT.test(row.about)) push(userJournals, monthOf(row), row);
    else if (row.about === 'assistant') push(assistantJournals, monthOf(row), row);
    else push(subjects, row.about, row);
  }

  for (const [month, list] of [...userJournals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    let text = `# User memories — ${month}\n\n`;
    const bySubject = new Map<string, ExportFact[]>();
    for (const row of list) push(bySubject, row.about, row);
    const sections: string[] = [];
    for (const subject of [...bySubject.keys()].sort()) {
      const lines = dedup(
        bySubject.get(subject)!.sort(byWhenThenId).map((row) => statementLine(row)),
      );
      sections.push(`## ${subjectText(subject)}\n\n${lines.join('\n')}`);
    }
    text += sections.join('\n\n');
    out.set(factsPath({ kind: 'journal', speaker: 'user', month }), `${text}\n`);
  }

  for (const [month, list] of [...assistantJournals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const lines = dedup(
      [...list].sort(byWhenThenId).map((row) => statementLine(row)),
    );
    out.set(
      factsPath({ kind: 'journal', speaker: 'assistant', month }),
      `# Assistant memories — ${month}\n\n${lines.join('\n')}\n`,
    );
  }

  for (const subject of [...subjects.keys()].sort()) {
    const lines = dedup(
      subjects.get(subject)!.sort(byWhenThenId).map((row) => statementLine(row)),
    );
    out.set(
      factsPath({ kind: 'subject', subject, unnamed: isShared(access) && readsAsSpeaker(subject) }),
      `# ${subjectText(subject)}\n\n${lines.join('\n')}\n`,
    );
  }

  return out;
}

export { subjectSlug };
