import { randomUUID } from 'node:crypto';

import {
  audienceOf,
  faultLogFields,
  isOutsiderTurn,
  makeAgentContext,
  PluginError,
  type AgentContext,
  type HookBus,
  type ToolDescriptor,
} from '@ax/core';

import { mayChangeMemory, resolveMemoryAccess, type MemoryAccess } from './access.js';
import type { AskFirst } from './ask-first.js';
import {
  recordFacts,
  SPEAKER_RULE_READS_AT_MOST,
  speakerScope,
  speakerSubject,
  type SpeakerScope,
} from './audience.js';
import { toolCaptureCheck } from './capture.js';
import { isStorable } from './change-tools.js';
import {
  addedRow,
  quietly,
  recordMemoryChange,
  removeMemoryChange,
  updateMemoryChange,
} from './changes.js';
import { conversationField, conversationOf } from './conversation.js';
import type { ExportFact } from './export-render.js';
import {
  askFirstMessages,
  FAILURE_MESSAGES,
  MemoryToolRefusal,
  NEVER_RIGHT_MESSAGE,
  NOT_THIS_HERE_MESSAGE,
  NOTE_FAILED_EVENT,
  toolFailure,
  type MemoryNoteErrorCode,
} from './failure.js';
import { liftAsked, othersMayHear, readHolds } from './holds.js';
import { readsOthersMemory, subjectText } from './member-names.js';
import { PLUGIN_NAME } from './plugin-name.js';
import {
  isRetractedValue,
  retractedRementionRows,
  sameValue,
  savedByPerson,
  selectProfileRows,
} from './profile.js';
import { hasStorage } from './recall-receipts.js';
import { deriveSlot } from './slots.js';
import { rewriteSpeaker, SPEAKER_SUBJECT } from './subject.js';
import {
  findActiveExtractedTwin,
  isCopyOf,
  saysGoneAgain,
  saysTheSame,
  wasNeverRight,
  type Forgotten,
  type InUse,
  type PriorRow,
  type TwinCandidate,
} from './twins.js';
import type { MemoryChange } from './types.js';

export const MEMORY_NOTE_TOOL_HOOK = 'tool:execute:memory_note';

export interface MemoryNoteInput {
  about: string;
  relation: string;
  value: string;
  when?: string;
  asked?: boolean;
}

// A failure is an `ok: false` result (`toolFailure`). Both runners flag that
// shape as a failed tool result (`isToolRefusal` in @ax/ipc-protocol).
export type MemoryNoteResult =
  | { ok: true; message?: string }
  | { ok: false; error: MemoryNoteErrorCode; message: string };

export const MEMORY_NOTE_DESCRIPTOR: ToolDescriptor = {
  name: 'memory_note',
  description:
    'Save a durable statement to memory with agent provenance. Human corrections take precedence over agent notes. ' +
    'The result has "ok": true only when the note was saved. ' +
    "Any other result means it wasn't saved or couldn't be confirmed, and its message says which: " +
    'say so to the person rather than claiming it was saved.',
  activityPhrase: 'Saving a note to memory',
  executesIn: 'host',
  inputSchema: {
    type: 'object',
    properties: {
      about: {
        type: 'string',
        minLength: 1,
        description:
          'The subject of the statement. Use the literal word `user` for the person you are talking with ' +
          '(not "you" or their name); otherwise the name of the person or thing the statement is about.',
      },
      relation: {
        type: 'string',
        minLength: 1,
        description: 'The relationship or attribute being recorded.',
      },
      value: {
        type: 'string',
        minLength: 1,
        description: 'The value or observation to remember.',
      },
      when: {
        type: 'string',
        minLength: 1,
        description:
          'Optional. A date like 2026-09-27, or a date-time with seconds and an explicit timezone like ' +
          '2026-09-27T14:00:00Z. Omit to mean now.',
      },
      asked: {
        type: 'boolean',
        description:
          'true only when the person asked you, in this message, to remember this, or just said yes when you asked. ' +
          'Leave it out for a note you decided to save.',
      },
    },
    required: ['about', 'relation', 'value'],
    additionalProperties: false,
  },
};

const ALLOWED_KEYS = new Set(['about', 'relation', 'value', 'when', 'asked']);

const NOT_SAVED =
  'NOT SAVED: nothing was written to memory — do not tell the person it was saved.';

const FIELDS_MESSAGE = 'about, relation and value must be non-empty strings.';
const ABOUT_TOO_LONG_MESSAGE = `about must be at most ${SPEAKER_RULE_READS_AT_MOST} characters.`;
/** What both engines take. */
const MAX_RELATION_CHARS = 1024;
const KEYS_MESSAGE = 'unexpected field(s) — only about, relation, value, when, asked are accepted.';
const ASKED_MESSAGE = 'asked must be true or false, or be omitted.';
const WHEN_MESSAGE =
  'when must be a date like 2026-09-27 or a date-time with seconds and an explicit timezone ' +
  'like 2026-09-27T14:00:00Z or 2026-09-27T14:00:00-07:00, or be omitted to mean now.';
/**
 * The refusal of a note about a person in a turn that keeps the speaker rule
 * (a personal agent's shared turn, any outsider's turn): the speaker could be
 * anyone in the room, so no note about a person is saved at all.
 */
export const PERSON_IN_SHARED_MESSAGE =
  "In a shared conversation, don't save notes about a person: not as `user`, not under their name, and " +
  "not as a personal detail in the value. If it's about the work (a project, a decision, a process, or who owns " +
  'what), save it again with the work as `about`, for example `team_standup`.';
/**
 * The refusal of a note under a person key in a team agent's member turn
 * (TASK-1204): a note about the person talking is saved under their own key,
 * so this only answers a subject that names some other person's key, one
 * cased or padded so it can't be read as `user`, or another word for the person
 * talking (`you`, `me`), which may have meant anybody. It says how to file the
 * note instead.
 */
export const TEAM_PERSON_KEY_MESSAGE =
  "Save it again with `user` as `about` if it's about the person you're talking with, " +
  "or the name of the person or thing it's about. Don't write a `user:` id.";

/**
 * The words a note `speakerSubject` files nowhere is refused with, by the
 * turn's speaker scope. A private turn files every subject, so it never gets
 * here; were it to, it would get the stricter words.
 */
function unfiledMessage(scope: SpeakerScope): string {
  return scope === 'team' ? TEAM_PERSON_KEY_MESSAGE : PERSON_IN_SHARED_MESSAGE;
}
// The same words whoever refused and why: that goes to the log, not the
// model. True for every refusal (TASK-1094 PR B review F4): a switch turned
// off, a conversation memory never learns from, a check that failed or timed
// out, a task check-in. So it names no cause, and never says memory is off.
const NOT_SAVED_HERE_MESSAGE = "Notes aren't being saved in this conversation right now.";

/** The note says something the person took out of memory, and they can have it back. */
const ASK_FIRST = askFirstMessages('call this again in the same words, with asked: true.');
/**
 * "Forget all of" stands against a note the agent makes on its own. Then it doesn't bring it up either.
 * The call to make comes first: some models leave `asked` out though the person did ask.
 */
const NOT_BY_YOURSELF_MESSAGE =
  'If the person asked you in this message to remember this, your next step is to call this again in the same words, with asked: true. ' +
  "Don't answer them before that. If they only mentioned it, leave it: they had everything about it forgotten. " +
  'Then just answer what they wrote about, and say nothing about notes or memory.';
/** They were asked about the thing and wrote back, but not about this note. Only the agent knows whether that was a yes. */
const ASKED_ABOUT_ANOTHER_MESSAGE =
  'The person had everything about this forgotten. You asked them about it, but not about this note, or not in these words. ' +
  "If they said yes and you haven't made that call again yet, make it first, in the words you asked about (a note with asked: true). " +
  'Otherwise ask them whether you may remember things about it again. ' +
  'Only if they say yes in their next message, call this again in the same words, with asked: true.';
/** The same once they were asked and wrote back, for a note that doesn't say what they want. */
const ANSWERED_MESSAGE =
  'The person had this taken out of memory, and you asked about it. If they said yes, call this again with asked: true.';
/** The same where nobody here can: a scheduled task, an outsider, a member who isn't an owner. */
const FOR_GOOD = {
  forgotten: 'This says something that was forgotten. Only an owner of this agent can have it remembered again.',
  neverRight: 'This says something that was marked as never right. Only an owner of this agent can have it remembered again.',
};

/**
 * The person's own row in the slot says something else. An agent's note can't
 * close that one, so memory would go on showing it and not the note.
 */
const THEIRS_MESSAGE =
  'the person saved something else about this themselves. If this is what is true now, find that memory with ' +
  'memory_recall and correct it with memory_fix. If it is about the past, call memory_note again with when.';

/** Saved, but memory goes on showing a newer one in the same slot. */
const HISTORY_MESSAGE =
  'Saved as history: a newer memory about the same thing stays current. If this is what is true now, ' +
  'correct that one with memory_fix.';

/** The write failed, and so did the look at what it did. */
const NOT_CONFIRMED_MESSAGE =
  'NOT CONFIRMED: this may or may not have been saved. Search with memory_recall before saying either.';

/** A refusal of this tool's own, in one of the fixed strings above. */
class NoteInputError extends MemoryToolRefusal {
  constructor(toolMessage: string, code?: 'invalid-payload' | 'forbidden') {
    super(MEMORY_NOTE_DESCRIPTOR.name, toolMessage, code);
  }
}

// Mirrors the engines' contract for FactStatementInput.when
// (@ax/memory-facts-contract): an instant with seconds and an explicit Z or
// +/-HH:MM offset. The tool checks it itself so the refusal can say what was
// wrong without relaying engine error text into model-visible output.
const EXPLICIT_OFFSET_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The `when` to record: a real calendar date becomes midnight UTC. */
function normalizeWhen(when: unknown): string {
  if (typeof when !== 'string' || when.trim() === '') throw new NoteInputError(WHEN_MESSAGE);
  const dateOnly = DATE_ONLY.exec(when);
  if (dateOnly !== null) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const d = new Date(Date.UTC(year, month - 1, day));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
      throw new NoteInputError(WHEN_MESSAGE);
    }
    return `${when}T00:00:00Z`;
  }
  if (!EXPLICIT_OFFSET_ISO.test(when) || !Number.isFinite(Date.parse(when))) {
    throw new NoteInputError(WHEN_MESSAGE);
  }
  return when;
}

/**
 * A note that restates an extracted row, and so was not written (TASK-649).
 * `debug`: ordinary, the fact is already in memory.
 */
export const NOTE_TWIN_EVENT = 'memory_note_twin';

/**
 * The conversation's rows, active and closed — `plugin.ts`'s `readPriorRows`.
 * Handed the note's resolved `access`, because whose memory it is decides
 * which rows the read may see (a team agent member's reads have no audience
 * scope, TASK-1204).
 */
export type NotePriorRowsFn = (
  ctx: AgentContext,
  access: MemoryAccess,
  query: { abouts: string[]; ownerUserId: string; conversationId: string },
) => Promise<PriorRow[]>;

/**
 * The REVERSE twin check (TASK-649, `twins.ts`): does this conversation
 * already hold an ACTIVE extracted row saying what the note says? Then the
 * note is not written — the fact is in memory, once, and a Fix, Undo, Forget
 * or Forget-Undo acts on the only row there is. The extracted row survives
 * with its `sourceRole`, which is what lets the person's own restatement of
 * a never-right value resurface (TASK-648).
 *
 * Only a conversation's note is checked (a routine run has none, TASK-616).
 * Fails OPEN: a read that throws is reported, with its cause, and the note
 * is written as before — a duplicate is the lesser loss.
 */
async function restatesExtractedRow(
  ctx: AgentContext,
  priorRows: NotePriorRowsFn,
  access: MemoryAccess,
  note: TwinCandidate,
): Promise<boolean> {
  const { conversationId } = conversationField(ctx);
  if (conversationId === undefined) return false;
  let prior: PriorRow[];
  try {
    prior = await priorRows(ctx, access, { abouts: [note.about], ownerUserId: access.userId, conversationId });
  } catch (err) {
    ctx.logger.warn(NOTE_FAILED_EVENT, {
      agentId: ctx.agentId,
      path: 'note',
      reason: 'twin-check-failed',
      ...faultLogFields(err),
    });
    return false;
  }
  if (findActiveExtractedTwin(note, prior) === undefined) return false;
  ctx.logger.debug(NOTE_TWIN_EVENT, { agentId: ctx.agentId, path: 'note' });
  return true;
}

/**
 * Send one note to the engine and answer the new row. `recordFacts`, like
 * every engine write: it stamps the turn's audience on the note (TASK-1091),
 * and sends it only because `about` is already where `speakerSubject` files it.
 * Handed the names this note was answered with, so a note asks once
 * (TASK-1146), and the access resolved for it, so it knows whose memory this is
 * (TASK-1204).
 */
async function writeNote(
  bus: HookBus,
  ctx: AgentContext,
  access: MemoryAccess,
  statement: { about: string; relation: string; value: string; when: string; slot?: string },
  provenance: 'agent' | 'human',
  speakerNames: readonly string[],
): Promise<{ id: string; until?: unknown }> {
  const result = await recordFacts<{ records?: Array<{ id?: unknown; until?: unknown }> }>(
    bus,
    ctx,
    access,
    'memory:facts:record',
    {
      statements: [
        {
          ...statement,
          provenance,
          ownerUserId: access.userId,
          // Not a routine run's hidden conversation (TASK-616).
          ...conversationField(ctx),
        },
      ],
    },
    speakerNames,
  );
  const records = result === null || typeof result !== 'object' ? undefined : result.records;
  if (
    !Array.isArray(records) ||
    records.length !== 1 ||
    typeof records[0]?.id !== 'string' ||
    records[0].id.trim() === ''
  ) {
    throw new PluginError({
      code: 'invalid-return',
      plugin: PLUGIN_NAME,
      hookName: MEMORY_NOTE_TOOL_HOOK,
      message: 'memory:facts:record returned no usable record for a single-statement note',
    });
  }
  return { id: records[0].id, until: records[0].until };
}

export async function registerMemoryNote(
  bus: HookBus,
  onFactsChanged: (ctx: AgentContext) => void,
  priorRows: NotePriorRowsFn,
  allRows: (ctx: AgentContext, access: MemoryAccess) => Promise<readonly ExportFact[]>,
  notes: (ctx: AgentContext, access: MemoryAccess) => Promise<Forgotten | undefined>,
  askFirst: AskFirst,
): Promise<void> {
  bus.registerService<{ input?: unknown }, MemoryNoteResult>(
    MEMORY_NOTE_TOOL_HOOK,
    PLUGIN_NAME,
    async (ctx, call) => {
      try {
        const raw = call?.input;
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new NoteInputError(FIELDS_MESSAGE);
        }
        const input = raw as Record<string, unknown>;
        if (Object.keys(input).some((key) => !ALLOWED_KEYS.has(key))) {
          throw new NoteInputError(KEYS_MESSAGE);
        }
        for (const field of ['about', 'relation', 'value'] as const) {
          const value = input[field];
          if (typeof value !== 'string' || value.trim() === '') {
            throw new NoteInputError(FIELDS_MESSAGE);
          }
        }
        // Both engines refuse an `about` this long in every audience, so
        // nothing is lost by saying so here, once, for every turn. Without
        // it a shared turn's long subject would be filed nowhere, unread, and
        // answer a refusal that says the note is about a person.
        if ((input.about as string).length > SPEAKER_RULE_READS_AT_MOST) {
          throw new NoteInputError(ABOUT_TOO_LONG_MESSAGE);
        }
        // No engine takes these either. Asked here, because the look for forgotten names takes longer the longer the text is.
        if (!isStorable(input.value as string) || (input.relation as string).length > MAX_RELATION_CHARS) {
          throw new NoteInputError(FAILURE_MESSAGES['invalid-input']);
        }
        const when = input.when === undefined ? undefined : normalizeWhen(input.when);
        if (input.asked !== undefined && typeof input.asked !== 'boolean') {
          throw new NoteInputError(ASKED_MESSAGE);
        }
        // TASK-1204: where a note about a person is filed depends on whose
        // memory this is (`speakerScope`), so a turn that isn't the owner's
        // own reads that first (one `agents:resolve`). The owner's own turn is
        // `'private'` on any agent, so it keeps TASK-1094's order: the ask,
        // then access.
        let access =
          audienceOf(ctx) !== 'private' || isOutsiderTurn(ctx) ? await resolveMemoryAccess(bus, ctx) : undefined;
        const scope: SpeakerScope = access === undefined ? 'private' : speakerScope(ctx, access);
        // A subject no name can file: in a turn that keeps the speaker rule
        // (TASK-1091) the person a note calls `user` could be anyone in the
        // room, and in a team agent's member turn (TASK-1204) `User` or
        // another person's key names someone the speaker can't vouch for.
        // Refused on the subject AS WRITTEN, before the ask (TASK-1094's
        // order) and before any engine call, so nothing is read or written.
        // `recordFacts` would refuse it anyway; refusing here says why, in
        // words the model can pass on. The same `speakerSubject` as the
        // observer and `recordFacts`, so the three can't drift (TASK-1136).
        // This is the rule with no names; the names come with the ask.
        if (access !== undefined && speakerSubject(scope, input.about as string, access.userId, []) === undefined) {
          throw new NoteInputError(unfiledMessage(scope), 'forbidden');
        }
        // TASK-1094: ask `memory:pre-capture` first, as every extraction
        // pass does (`captureCheck`). A plugin that keeps a conversation
        // out of memory keeps the agent's own notes in it out too; otherwise
        // the agent could write down what memory was told not to learn.
        // After the input and person checks, so those refusals still say
        // what's wrong; before the engine, so a refused note reads nothing
        // and writes nothing. An answer memory can't read throws
        // `invalid-return`, and the note is not saved.
        const speakerNames = await toolCaptureCheck(
          bus,
          ctx,
          MEMORY_NOTE_DESCRIPTOR.name,
          NOT_SAVED_HERE_MESSAGE,
        );
        access ??= await resolveMemoryAccess(bus, ctx);
        // TASK-1146: the answer names the people speaking in the
        // conversation. A note filed under one of their names (`vinay`) is a
        // note about a person: refused like `user`, with the same words, in a
        // turn that keeps the speaker rule, and filed under the member's own
        // key, like `user`, in a team agent's member turn (TASK-1204). A
        // private turn files `user` under the owner's key, as always (design
        // §3.2). Before the twin check, so it compares the key the note is
        // filed under.
        const about = speakerSubject(scope, input.about as string, access.userId, speakerNames);
        if (about === undefined) {
          throw new NoteInputError(unfiledMessage(scope), 'forbidden');
        }
        const slot = deriveSlot(input.relation as string);
        const note = {
          about,
          relation: input.relation as string,
          value: input.value as string,
          ...(slot !== null ? { slot } : {}),
        };
        // What the person took out of memory comes back only once they were
        // asked and wrote back, and only where they may change this memory. A
        // read that fails saves nothing: bringing one back is the worse mistake.
        const mayChange = mayChangeMemory(ctx, access);
        const asked = input.asked === true && mayChange;
        const rows = await allRows(ctx, access);
        // What memory shows: a row it hides doesn't say anything already.
        const hidden = retractedRementionRows(rows, rows);
        const open = rows.filter((row) => row.until === undefined && !hidden.has(row));
        const saysIt = open.some((row) => isCopyOf(row, note) || isCopyOf(note, row));
        // What they were asked about counts as in use, once the agent says
        // they want it. What is in use doesn't come back: they have it already.
        const answered = askFirst.answered(ctx);
        const question = answered.find((one) => saysTheSame(one, note));
        const isAnswered = question !== undefined;
        const isTheirWish = asked && (isAnswered || open.some((one) => saysTheSame(one, note)));
        // What is left of the forgotten ones that are erased. The same rule.
        // Their wish doesn't go by them, so in a private chat a lost key costs
        // them a question and not the note.
        let erased: Forgotten | undefined;
        // For a thing forgotten as a whole no yes counts where others may hear.
        const othersHear = othersMayHear(ctx);
        let held = othersHear ? await readHolds(bus, ctx, access) : undefined;
        if (!isTheirWish) {
          try {
            erased = await notes(ctx, access);
            if (!othersHear) held = await readHolds(bus, ctx, access);
          } catch (err) {
            if (!asked) throw err;
            askFirst.refused(ctx, note);
            const failed = toolFailure(ctx, err, 'note', NOTE_FAILED_EVENT, NOT_SAVED);
            return { ...failed, message: `${NOT_SAVED} ${ASK_FIRST.unknown}` };
          }
        }
        // `wasAsked`: they were, and the agent only left out `asked`.
        const refusal = (why: 'forgotten' | 'neverRight', wasAsked: boolean): NoteInputError => {
          if (isOutsiderTurn(ctx)) return new NoteInputError(NOT_THIS_HERE_MESSAGE, 'forbidden');
          if (!mayChange) return new NoteInputError(FOR_GOOD[why], 'forbidden');
          if (!wasAsked) askFirst.refused(ctx, note);
          return new NoteInputError(wasAsked ? ANSWERED_MESSAGE : ASK_FIRST[why], 'forbidden');
        };
        // What it names that was forgotten as a whole. When memory says the very same already, that is no news.
        // Nor was it read when they said yes to this very note. A yes to another doesn't count: it can have been a no.
        const named = open.some((row) => saysTheSame(row, note)) ? [] : (held?.over(note) ?? []);
        if (named.length > 0) {
          // Nor is a member told who can't change this memory: the Memory page doesn't show them what was forgotten.
          if (othersHear || !mayChange) throw new NoteInputError(NOT_THIS_HERE_MESSAGE, 'forbidden');
          if (isAnswered) throw new NoteInputError(ANSWERED_MESSAGE, 'forbidden');
          if (!asked) throw new NoteInputError(NOT_BY_YOURSELF_MESSAGE, 'forbidden');
          askFirst.refused(ctx, note);
          const askedAbout = new Set(answered.flatMap((one) => held?.over(one) ?? []));
          const isAskedAbout = named.every((one) => askedAbout.has(one));
          throw new NoteInputError(isAskedAbout ? ASKED_ABOUT_ANOTHER_MESSAGE : ASK_FIRST.everything, 'forbidden');
        }
        // They said yes to the thing, whatever becomes of this note: memory can say it already.
        if (asked && isAnswered && !othersHear) await liftAsked(bus, ctx, access, question);
        const isAgain = (why: 'forgotten' | 'neverRight', shown: InUse['shown'], yes: InUse['answered']): boolean =>
          saysGoneAgain(why, note, rows, erased, { shown, answered: yes });
        if (isAgain('forgotten', open, asked ? answered : [])) {
          throw refusal('forgotten', !isAgain('forgotten', open, answered));
        }
        // They had it remembered again. In a slot the note takes that row's
        // place. Outside one it would be a second line with the same value.
        const isBack = slot === null && open.some((row) => isCopyOf(note, row));
        if (!asked && isBack && isAgain('forgotten', [], [])) return { ok: true };
        // Memory hides a value marked never right in its slot, unless it is the
        // person's own word. An agent's note of it would close the good memory
        // there and then be hidden itself. It comes back by their wish, and as
        // theirs, but only what they once saved themselves: the agent could have
        // written anything else, and marked it, itself.
        const neverRight = slot !== null && isRetractedValue(rows, about, slot, note.value);
        const canComeBack = neverRight && savedByPerson(rows, about, slot, note.value);
        const comesBack = canComeBack && isTheirWish;
        if (neverRight && !comesBack) {
          // Memory may show it with more detail, as what it was corrected to.
          // Then it isn't there as they ask for it, so that is no "saved".
          if (saysIt && !(asked && canComeBack)) return { ok: true };
          throw mayChange && !canComeBack
            ? new NoteInputError(NEVER_RIGHT_MESSAGE, 'forbidden')
            : refusal('neverRight', isAnswered);
        }
        // Once such a row is erased nothing hides the value, and nothing says
        // whose word it was. By their wish it is an ordinary note.
        if (wasNeverRight(note, erased)) {
          if (saysIt && !asked) return { ok: true };
          throw refusal('neverRight', isAnswered);
        }
        // Outside a slot nothing ever hid it.
        if (isAgain('neverRight', open, asked ? answered : [])) {
          throw refusal('neverRight', !isAgain('neverRight', open, answered));
        }
        const inSlot = slot === null ? [] : open.filter((row) => row.about === about && row.slot === slot);
        const others = inSlot.filter((row) => !isCopyOf(row, note));
        const theirs = others.find((row) => row.provenance === 'human');
        // About the time before theirs: history, and theirs is what stays true.
        // The engine leaves such a note open, so nothing it answers says so.
        const beforeTheirs =
          theirs !== undefined && when !== undefined && Date.parse(when) < Date.parse(theirs.when);
        if (asked && !comesBack && theirs !== undefined && !beforeTheirs) {
          const refusal = new NoteInputError(THEIRS_MESSAGE, 'forbidden');
          return toolFailure(ctx, refusal, 'note', NOTE_FAILED_EVENT, 'NOT SAVED:');
        }
        // Memory says this already, so there is nothing to write. A second row
        // would take away the Undo of the change that saved the first, or be
        // left behind by it. When they asked for another spelling, that is what
        // they get. Not when something else stands in the slot as well: memory
        // may go by that, and then saying it again is what puts it right.
        const isSaid = open.some(
          (row) =>
            row.provenance !== 'extracted' &&
            isCopyOf(row, note) &&
            (asked ? row.value === note.value : sameValue(row.value) === sameValue(note.value)),
        );
        if (isSaid && when === undefined && others.length === 0) return { ok: true };
        if (!comesBack && (await restatesExtractedRow(ctx, priorRows, access, note))) return { ok: true };
        // Undo for a saved note is a Forget, which takes every copy. So a note
        // that says what an open row says is no change, unless memory goes by
        // something else in that slot. Nor is one about the time before theirs:
        // what memory says is true now stays the same.
        const [current] = selectProfileRows(inSlot, 1, rows);
        const isNew = !open.some((row) => isCopyOf(row, note)) || (current !== undefined && others.includes(current));
        const change: MemoryChange | undefined =
          asked && isNew && !beforeTheirs && hasStorage(bus) && conversationOf(ctx)
            ? { id: randomUUID(), at: new Date().toISOString(), kind: 'saved', before: [] }
            : undefined;
        if (change !== undefined) await recordMemoryChange(bus, ctx, change);
        // A row of the person's dated ahead would stand in the way of what they
        // say next, so one that comes back is never later than now.
        const at = new Date().toISOString();
        const ahead = when !== undefined && Date.parse(when) > Date.parse(at);
        const statement = { ...note, when: when === undefined || (comesBack && ahead) ? at : when };
        let written: { id: string; until?: unknown };
        try {
          written = await writeNote(bus, ctx, access, statement, comesBack ? 'human' : 'agent', speakerNames);
        } catch (err) {
          // It may have been saved though the answer was lost. If so, or if
          // the rows can't say, it stays on the list.
          const now = await allRows(ctx, access).catch(() => undefined);
          if (now === undefined) {
            onFactsChanged(ctx);
            return { ...toolFailure(ctx, err, 'note', NOTE_FAILED_EVENT, NOT_SAVED), message: NOT_CONFIRMED_MESSAGE };
          }
          const added = addedRow(rows, now, note);
          if (added === undefined) {
            if (change !== undefined) await quietly(ctx, removeMemoryChange(bus, ctx, change.id));
            throw err;
          }
          written = added;
        }
        onFactsChanged(ctx);
        // Behind the person's own, or closed as it arrived, which only the
        // engine can say: then there is nothing to undo after all.
        if (isNew && (beforeTheirs || written.until !== undefined)) {
          if (change !== undefined) await quietly(ctx, removeMemoryChange(bus, ctx, change.id));
          return { ok: true, message: HISTORY_MESSAGE };
        }
        if (change !== undefined) {
          const own = rewriteSpeaker(SPEAKER_SUBJECT, access.userId);
          const aboutText = subjectText(about, own, readsOthersMemory(ctx, access));
          const savedBy = comesBack ? 'person' : 'agent';
          const after = { id: written.id, ...statement, savedBy, aboutText } as const;
          await quietly(ctx, updateMemoryChange(bus, ctx, change.id, after));
        }
        return { ok: true };
      } catch (err) {
        return toolFailure(ctx, err, 'note', NOTE_FAILED_EVENT, NOT_SAVED);
      }
    },
  );
  await bus.call(
    'tool:register',
    makeAgentContext({ sessionId: 'init', agentId: PLUGIN_NAME, userId: 'system' }),
    MEMORY_NOTE_DESCRIPTOR,
  );
}
