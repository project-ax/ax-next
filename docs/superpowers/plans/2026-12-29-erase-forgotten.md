# Erased After 30 Days Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 30 days after someone forgets a memory, its text is gone from the database: the row, its older copies, and the snapshots that quote it. It still isn't learned again from a chat.

**Architecture:** A daily sweep in `@ax/memory` finds the memories whose 30 days are up. For each it writes a note made of keyed hashes, cleans the snapshots, and only then has the store delete the rows. The check that keeps a forgotten memory from being learned again runs the same rules on rows (before) and on notes (after).

**Tech Stack:** TypeScript, the `@ax/core` hook bus, Kysely/Postgres, better-sqlite3 (FTS5), `node:crypto`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-simpler-memory-design.md`, section "Forget" and step 3 (on branch `design/simpler-ax`, not on main). Steps 1 (#1366) and 2 (#1369) are on main. Their rules are in `.claude/memory/decisions/2026-12-25-FORGET-FIX.md` and `2026-12-27-tell-the-agent.md`.

## Global Constraints

- "After 30 days: It is erased for good." "Undo works" until then.
- "Erasing takes every copy we keep, not only the row: the sentences written from it, and the snapshots behind 'memories used'." The chat where it was said stays. Database backups run out on their own schedule. (The sentences are step 4.)
- "Only on purpose" (Vinay, 2026-12-26): a forgotten memory comes back by Undo, or by asking the agent to remember it. No new word rules and no model judge. This step must not change which statements the check drops.
- The note holds no words: "keyed hashes of the value, of the part before its detail, and of each word and number in order, with a key per agent". We hash who it was about too.
- **Memories forgotten before this release get their 30 days from the first sweep**, not from the day they were forgotten. Today's dialog says "It stays in History".
- No raw text in a log line, ever: counts, ids and reasons only.
- No import between plugins. Hook payloads carry no store names. Both stores pass one shared contract.
- The extraction prompt doesn't change. Its fingerprint is pinned.
- Tests use made-up data only. Nothing touches production.

## Review Focus

1. **A crash or an error halfway through the sweep.** Order: note, snapshots, row last. The next sweep finds the row again and finishes. Never a deleted row without its note, or text left in a snapshot that nothing will look for again. → Task 4
2. **Someone presses Undo while the sweep runs.** The store refuses to erase an open row, and the sweep removes the note it had written. The memory works as before. → Tasks 1 and 4
3. **The same value was saved again on purpose after the Forget.** That row stays, and stays in use. → Tasks 2 and 4
4. **The check gives another answer on notes than on rows.** It must not: every existing case runs both ways, plus random ones. → Task 2
5. **One person's Forget seen from another's chat.** A note counts exactly where the row did: the owner's own on a Just-me agent, everyone's on a shared one, and only shared rows in a shared channel. → Task 3

---

### Task 1: Both stores can list what was taken back, and erase it

Model: standard.

**Files:**
- Modify: `packages/memory-facts-contract/src/index.ts`, `packages/memory-facts-postgres/src/{plugin,purge,schema}.ts`, `packages/memory-facts-sqlite/src/{plugin,purge,schema}.ts`
- Test: the shared contract (`runFactsContract`), `packages/memory-facts-sqlite/src/__tests__/erase.test.ts`

**Interfaces, produced:**
```ts
export interface FactScanInput {
  ownerUserId?: string;
  after?: string;
  limit?: number;
  /** Only rows somebody took back: closed, with no row that replaced them. */
  retracted?: true;
}
/** `memory:facts:erase`: delete closed rows for good. There is no undo. */
export interface EraseInput { ids: string[] }
/** The ids that are gone. An open row, an unknown id and another agent's id are left out. */
export interface EraseOutput { erased: string[] }
```

Rules:
- `retracted` is `true` or absent. Anything else is `invalid-payload` (`false` and `null` included). In SQL: `closed_by IS NULL AND valid_end <> INFINITY_SENTINEL`. It pages like the plain scan, and a never-right row is in it.
- `erase` runs in one transaction: delete the named rows of this agent whose `valid_end <> INFINITY_SENTINEL`, and change no other row. It does not re-settle the chain. A row that an erased one had replaced keeps its `valid_end` and its `closed_by`, which then names a row that isn't there any more. Ids come back in the caller's order, each once. `ids` must be an array of non-empty strings, else `invalid-payload`. `[]` does nothing.
- `resettleSlotGroups` honours such an end. When a stored row's `closed_by` names no row in the table, the replay may end it earlier than the stored `valid_end`, never later: after the row's own arrival is settled, if its replayed end is later than the stored one, it takes the stored `valid_end` and `closed_by`. A `closed_by` that names a retracted row is still re-derived without it, as today.
- Each store gets a partial index for `retracted`, on `(agent_key, id)`.
- sqlite: a plain DELETE leaves the text in free pages and in the FTS5 index. Open the connection with `PRAGMA secure_delete = ON`, set FTS5's `secure-delete` option (`INSERT INTO <fts>(<fts>, rank) VALUES('secure-delete', 1)`), and delete through `deleteIndexedFactRows` first. That still leaves older copies that SQLite made when it moved a row between pages, so an erase that removed something also rewrites the file: it takes the "cleaned" mark away in the same transaction as the delete, then runs `VACUUM` and `wal_checkpoint(TRUNCATE)`, and puts the mark back when both worked. Best effort: a busy or full disk must not fail the erase, and the missing mark makes the next erase or the next open finish the job. `ids` that erase nothing leave the file alone.
- sqlite, once per database file: what was written before these settings can still sit in free pages and in old FTS5 segments. On open, after the settings and the migrations, if the file isn't marked as cleaned: FTS5 `rebuild`, then `VACUUM`, then the checkpoint, and only then the mark. If any of it fails (busy, disk full), the store opens as usual, a warning is logged without any text, and the next open tries again. A new, empty file is just marked.

- [ ] **Step 1: Write the failing tests,** in the shared contract:
  - `scan({ retracted: true }) returns forgotten and never-right rows, and no open or replaced one`, `… pages through them` (limit 2 of 5), `… keeps the owner scope`, `… refuses false, null and "true"`.
  - `erase removes a forgotten row`: recall with `activeOnly: false`, a plain scan and a `batchKey` replay no longer return it.
  - `erase refuses an open row`: `erased` is `[]` and recall still returns it. `… another agent's row`, `… an unknown id`, the same.
  - `erase removes a replaced row and leaves its neighbours as they were`: Austin (2018), Seattle (2020), Boston (2023) in `lives_in`; erase Seattle; Austin still ends at Seattle's `when`, with the same `closedBy`; Boston is open.
  - `erase changes no other row`: over 300 random histories of record, supersede, replace, revert and reinstate with a fixed seed, erasing any retracted or replaced row leaves every other row exactly as it was.
  - `a later change to the chain doesn't open what an erased row had ended`: Seattle (2020, extracted), Boston (2023, human), then Austin (2018, extracted), which Seattle bounds; erase Seattle; then supersede and reinstate Boston, and reindex a pending row into the chain. Austin stays closed at 2020 throughout.
  - `a value whose closer was forgotten, not erased, still comes back`: the existing re-open on `supersede` is unchanged.
  - `erase lists each id once, in the order asked`.
  - sqlite only, `the text is not in the file any more`: a database on disk, 50 rows, one with the value `zanzibarquokka`; supersede and erase it; close; read the `.db` and `-wal` bytes; neither contains it, in any case. Prove the test bites: it must fail without the two `secure-delete` settings.
  - sqlite only, `nor when it was written before this release`: the same with a file written without the settings, in which the row was also indexed twice and other rows were cleared; open it with the new code, erase, close, read the bytes. It must fail without the `rebuild` and without the `VACUUM`.
  - sqlite only, `nor in a copy left behind when a row moved`: a fixed-seed run of many small records and erases, chosen so that a leftover copy is there without the `VACUUM` after an erase; with it, no erased value is in the bytes. And `an erase that couldn't rewrite the file still erases, and the next open finishes`.
  - sqlite only, `the clean-up changes no answer`: every row reads back the same, and the keyword and the vector search give the same results before and after it, on a file with more than 1,024 vectors of which the first few hundred were deleted. `it runs once`, and `a failed one is tried again on the next open`.
- [ ] **Step 2: Run them.** `pnpm --filter @ax/memory-facts-sqlite test` and `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm --filter @ax/memory-facts-postgres test`. Expected: FAIL, `memory:facts:erase` not registered.
- [ ] **Step 3: Implement** in both stores, and add the hook to both manifests.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(memory-facts): list what was taken back, and erase it for good`

### Task 2: One set of rules, for rows and for notes

Model: most capable. A wrong answer here silently loses true memories or brings forgotten ones back.

**Files:**
- Modify: `packages/memory/src/twins.ts`
- Test: `packages/memory/src/__tests__/twins.test.ts`, `packages/memory/src/__tests__/forgotten-notes.test.ts`

**Interfaces, produced in `twins.ts`:**
```ts
/** Turns one piece of text into what a note holds. `kind` keeps a word's hash from matching a value's. */
export type Hide = (kind: 'about' | 'relation' | 'slot' | 'value' | 'word', text: string) => string;

/** What a forgotten row leaves behind: enough to know it when it is said again, and no text. */
export interface ForgottenNote {
  about: string;
  relation: string;                         // '' when the label has no words
  slot?: string;                            // the slot it is in
  overSlot?: string;                        // `foldInItsSlot`'s slot, when that is another
  value: string;
  fronts: { value: string; comma: boolean }[]; // every part before a detail; `comma`: only where a comma can open one
  words: string[];                          // parts(value, none), in order
  label: string[];                          // contextWords(row)
  claim: { words: string[]; about?: string[] }; // what `claimsWhatIsGone` compares
  neverRight?: true;                        // marked never right, not forgotten: `hasForgottenTwin` skips it
  valueWords?: string[];                    // on a never-right note only: what `hasRetractedTwin` compares, nothing excluded yet
}
export function noteOf(row: TwinCandidate, hide: Hide): ForgottenNote;

/** Forgotten things to compare with, and how their text was hidden. */
export interface Forgotten { hide: Hide; notes: readonly ForgottenNote[] }
export function hasForgottenTwin(statement: TwinCandidate, rows: readonly PriorRow[], erased?: Forgotten): boolean;
export function claimsWhatIsGone(rows: readonly PriorRow[], erased?: Forgotten): (claim: TwinCandidate) => boolean;
export function hasRetractedTwin(statement: TwinCandidate, rows: readonly PriorRow[], erased?: Forgotten): boolean;

/** The rows an erase takes: forgotten at or before `cutoff`, and the closed copies saved before that Forget. */
export function goneForGood<T extends PriorRow & { recordedAt: string }>(rows: readonly T[], cutoff: string): T[];
```

How, where the signature leaves a choice:
- Rows go through the same matcher as notes: `noteOf(row, plain)`, with `plain = (_kind, text) => text`. So there is one set of rules, and the statement is prepared once per `Hide`.
- `opens(short, long)` becomes set membership. `fronts(value)` is every `value.slice(0, i)`, `i >= 1`, where the detail pattern matches at `i`. "The forgotten value opens what was said" is "one of the said value's fronts is the forgotten value". The other way round is "one of the note's fronts is the said value".
- Whether a comma can open a detail is not in the note, because it would name the slot: compare the hidden slot with `hide('slot', 'lives_in')` and `hide('slot', 'birthday')`. No front is longer than 8,192 characters, the most a stored value can have.
- `parts(value, exclude)` is `parts(value, none)` minus `exclude`. The "last word counts" rule is applied before that, so excluding by hash gives the same list.
- `goneForGood`: a row is due when `isForgotten` and `until <= cutoff`. With it go rows that are closed but NOT forgotten (replaced, or marked never right), saved at or before that Forget, for which `sameWithDetail` holds. **Only when it was already over by then (Task 6 Step 1):** one that was still in use is another memory, and nobody forgot it. So does a closed one saved later, if memory hides it as a value marked never right (`retractedRementionRows`): what a person says on purpose is never hidden that way. An open row never goes, nor one forgotten later: its own 30 days still run. **An erase never changes what memory shows**: a never-right or replaced row can be the only thing that hides an open row with its value. If taking a Forget and its copies would change which open rows `rementionedSlotRows` hides, or which rows `selectProfileRows` picks, that Forget and its copies stay for now, and a later sweep looks again. The same must hold for what a shared channel reads (shared rows only) and for what each owner reads (their own rows only). Owners aren't compared: on a shared agent the copies are other people's, and on a Just-me agent such a row is one nobody can see.

- [ ] **Step 1: Write the failing tests**
  - Run every existing `hasForgottenTwin` and `claimsWhatIsGone` case in `twins.test.ts` a second time, with the forgotten row given as a note under a keyed hide (`createHmac('sha256', key)`), through one shared table so no case can be left out.
  - `rows and notes agree`: 20,000 pairs built from a seeded generator (values with commas, brackets, numbers, signs, capitals, small words, other scripts; the same, near and other labels; slots, no slot, `pending`; claims; negations). `hasForgottenTwin` and `claimsWhatIsGone` give the same answer either way. At least 15% of the pairs match, and at least 15% don't, or the test fails for proving nothing.
  - `a note holds no text`: no word of 3 letters or more from about, relation, slot or value appears in `JSON.stringify(note)`. Two keys give notes with nothing in common.
  - `an erase changes nothing that memory shows`: on seeded random memories, `rementionedSlotRows` and `selectProfileRows` answer the same before and after; and by hand, an open "Seattle" from an agent's reply that a never-right "Seattle" hides, and one that a replaced "Seattle" hides behind "Boston", each with "Seattle, Washington" due.
  - `the three checks drop the same before and after an erase`: on the same memories, with notes for the forgotten and never-right rows that went.
  - `today's code still knows yesterday's notes`: some 15 finished notes, committed as literals with a fixed key (numbers, signs, brackets, a claim, a "no longer", small words, a never-right one), each with a statement it must catch and one it must not.
  - `goneForGood`: forgotten 31 days ago goes, 29 days ago stays; an older replaced "Seattle" goes with a forgotten "Seattle, Washington"; so does a never-right one; "Seattle" saved again on purpose after the Forget stays; a second "Seattle" forgotten 5 days ago stays; "Boston" stays.
- [ ] **Step 2: Run them.** `pnpm --filter @ax/memory exec vitest run src/__tests__/twins.test.ts src/__tests__/forgotten-notes.test.ts`. Expected: FAIL, `noteOf` is not exported.
- [ ] **Step 3: Implement.** No behaviour change for rows: `twins.test.ts`, `forget.test.ts`, `forget-chat.test.ts`, `observer.test.ts` and `outside-text.test.ts` pass untouched. While working, compare old and new on the random pairs with the old file kept aside (not committed), and say in the report how many pairs were compared and that none differed.
- [ ] **Step 4: Run them again.** Expected: PASS.
- [ ] **Step 5: Commit** `refactor(memory): one set of rules for what was forgotten, with or without its text`

### Task 3: Notes are kept, and the check reads them

Model: standard.

**Files:**
- Modify: `packages/memory-facts-contract/src/index.ts` and both stores' `scan` (`ownerUserId` on a row), with a contract test
- Create: `packages/memory/src/forgotten-notes.ts`
- Modify: `packages/memory/src/{plugin,observer,note-tool,facts-scan}.ts`
- Test: `packages/memory/src/__tests__/{forgotten-notes,observer,note-tool,shared-agent}.test.ts`

**Interfaces**
- Consumes: Task 1's `scan({ retracted: true })`; Task 2's `noteOf`, `Forgotten`, and the new last parameter of the three checks. `noteOf` takes the whole row: without `until` and `neverTrue` a never-right note would count as forgotten.
- Produces, in `forgotten-notes.ts`:
```ts
/** Where the row counted, so the note counts in the same places. */
export interface StoredNote extends ForgottenNote { ownerUserId?: string; shared: boolean }
export function canKeepNotes(bus: HookBus): boolean;
/** This agent's hide, making its key the first time. Only the sweep calls it with `create: true`. */
export function hideFor(bus: HookBus, ctx: AgentContext, opts: { create: boolean }): Promise<Hide | undefined>;
export function keepNote(bus: HookBus, ctx: AgentContext, row: ExportFact, hide: Hide): Promise<void>;
export function removeNote(bus: HookBus, ctx: AgentContext, rowId: string): Promise<void>;
export function readNotes(bus: HookBus, ctx: AgentContext, scope: { ownerUserId?: string; sharedOnly: boolean }): Promise<Forgotten | undefined>;
export function deleteNotes(bus: HookBus, ctx: AgentContext, agentId: string): Promise<void>;
```
- Storage keys: `memory:forgotten:<agentId>:<rowId>`, one per erased row, `{ v: 1, ...StoredNote }`. The key: `memory:forgotten-key:<agentId>`, 32 random bytes in base64, encrypted by `credentials:envelope-encrypt`. `agentId` goes through `encodeURIComponent` in both.
- Hide: `HMAC-SHA256(key, kind + '\0' + text)`, first 16 bytes, base64url.
- `ScannedFactRecord` in the contract gains `ownerUserId?: string`, returned by both stores as recorded, because the sweep acts as no person and a note must count exactly where its row did. It stays inside the host: nothing that answers a page or an agent passes it on.

Rules:
- `canKeepNotes` needs `storage:get`, `storage:set`, `storage:list-prefix`, `storage:delete`, `storage:delete-prefix` and both `credentials:envelope-*` hooks. Without them there are no notes, and Task 4 erases nothing. They join `optionalCalls` with that degradation: `forgotten memories stay hidden in the database instead of being erased after 30 days`.
- After writing a new key, read it back and use what is stored. A key that can't be decrypted throws. It is never replaced: the old notes would stop working.
- The observer's check reads `scan({ retracted: true })` plus the notes, instead of the whole memory. `closingWhatTheyName` needs open rows, so it reads the whole memory, and only when a statement says something is over (`whatIsOver` gives a value). `memory_note` keeps its whole read and adds the notes.
- Notes are scoped like `readAllRows`: `ownerUserId` equal on a Just-me agent, any on a shared one; `shared: true` only, when the turn is shared.
- If the notes can't be read: the observer goes on with the rows it has and logs, as it does today when the rows can't be read. `memory_note` saves nothing, as today, unless the person asked for it (`asked`): then the notes don't matter, so it doesn't read them.
- **A never-right value in a slot.** Today its row hides what repeats it, on every read. After the erase only the note is left, and no read looks at notes. So `twins.ts` gets `wasNeverRight(statement: TwinCandidate, erased: Forgotten | undefined): boolean`: a never-right note with the same `about`, slot and value (`sameValue`). The observer drops such a statement unless the person said it in their own turn (`sourceRole: 'user'`). `memory_note` without `asked` answers as it does for a never-right row: `{ ok: true }` when an open row says it, else `SAID_NEVER_RIGHT_MESSAGE`, or `NEVER_RIGHT_FOR_GOOD_MESSAGE` where they may not change this memory. With `asked` it is an ordinary note and saved as the agent's: nothing hides it any more, so it needn't be the person's own. `memory_fix` stays as it is, because the person asks for every fix.

- [ ] **Step 1: Write the failing tests**
  - `a memory erased from the store is still not learned again`: forget "Seattle", write its note, erase the row; a pass that finds "Seattle", and one that finds "Seattle, Washington", store nothing. "Boston" is stored.
  - `asking for it brings it back`: `memory_note` with `asked: true` stores it, with the note there. Without `asked` it answers `FORGOTTEN_MESSAGE`.
  - `an ordinary pass doesn't read the whole memory`: count scan calls; all carry `retracted: true`. One with "no longer lives in Denver" reads the rest once.
  - Scope: on a Just-me agent, a note of another owner's row changes nothing; on a shared agent Alice's note holds in Bob's chat; in a shared channel a private row's note changes nothing.
  - `a never-right value stays away once it is erased`, on a Just-me agent: a shared channel saved "Seattle", its owner fixed it to "Seattle, Washington" as never right, and later forgot that. Notes for both, both erased. "Seattle" from the agent's reply in the channel isn't stored, and `memory_note` refuses it there. With `asked: true` in the owner's own chat it is saved and shown. Said by the owner in their own turn in that channel, the observer stores it.
  - `one agent's notes mean nothing to another`: the same value, another agent, is stored.
  - `a key that can't be opened is not replaced`: decrypt throws; `hideFor({ create: true })` rejects and the stored key is unchanged.
- [ ] **Step 2: Run them.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter @ax/memory test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(memory): a forgotten memory stays forgotten once its text is gone`

### Task 4: The sweep

Model: standard, reviewed by the most capable. It deletes people's data.

**Files:**
- Create: `packages/memory/src/erase.ts`
- Modify: `packages/memory/src/{plugin,recall-receipts,changes,index}.ts`, `packages/channel-web/src/components/workspace/memory-copy.ts` and its tests
- Create: `docs/runbooks/forgotten-memories.md`
- Modify: `deploy/charts/ax-next/templates/{hook-secret.yaml,_helpers.tpl}` (comments only), `packages/memory/src/{forgotten-notes,note-tool}.ts`
- Test: `packages/memory/src/__tests__/{erase,changes,recall-receipts,surface}.test.ts`

**Interfaces, produced in `erase.ts`:**
```ts
export const KEEP_FORGOTTEN_DAYS = 30;
export interface EraseReport { agents: number; erased: number; failed: number }
/** One sweep over every agent. Never throws: an agent that fails is logged, counted, and tried again next time. */
export function eraseForgotten(bus: HookBus, deps: { now: () => Date }): Promise<EraseReport>;
```
- `MemoryPluginConfig` gains `erase?: { initialDelayMs?: number; intervalMs?: number }`, defaults 10 minutes and 24 hours, `intervalMs: 0` for off. Timers are `unref`ed and cleared in `shutdown`, which tells a running sweep to stop after the agent it is at, and waits for that beside the scheduler and the exporter, not before them: the kernel gives a plugin 10 seconds. One sweep at a time.
- In `recall-receipts.ts`: `dropFromReceipts(bus, ctx, agentId, ids: ReadonlySet<string>): Promise<void>`. In `changes.ts`: `dropFromChanges(...)`, the same. Step 4 of the design adds a third for the sentences, called at the same place: keep one array of these in `erase.ts`.

One agent, in this order:
1. `scan({ retracted: true })`. A row is due when it is forgotten and `max(until, since) <= now - 30 days`. `since` is `memory:erase-since`, written by the first sweep ever. Nothing due: next agent.
2. Scan the whole memory, and take `goneForGood`.
3. Write a note for each that was forgotten or marked never right. A replaced copy gets none: no check counted it while it was there, and a note would drop more than the row did.
4. Drop them from the snapshots (`dropFromReceipts`, `dropFromChanges`), and delete each `/memory` file of this agent that still holds one of their values: a failed export, or a Forget from before #1366, can have left one. The next change or session writes the file again.
5. `scan({ retracted: true })` once more: if a noted row is missing or has another `until`, someone pressed Undo. Then take the notes back and end this agent's turn. Else `memory:facts:erase`.
6. For each noted id that didn't come back as erased, `removeNote`: someone pressed Undo.

Rules:
- A note stands in for a row that is gone. A sweep that stopped can leave one whose row is still there, and Undo would then not be the end of it. So an agent's turn starts by removing every note whose row is still in the memory, whatever its state; step 3 writes it again when the row is due. That takes one whole scan a day for an agent with notes, shared with step 2.
- Agents come from `agents:list-ids` (optional call, the same degradation). The context is `{ agentId, userId: 'system' }`. It calls no `agents:resolve` and acts as no person.
- Snapshots are found with one `storage:list-prefix` per kind, read once per sweep and only when something is due. Each rewrite goes through `inWriteOrder` and reads the value again inside it. A value that can't be parsed is left alone and counted as failed.
- In a receipt, a statement with an erased id goes, and a receipt with none left goes. In a change: `saved` and `fixed` go whole when any row in them is erased. A `forgot` stays as `{ id, at, kind, userId, before: [], erased: true }`: the after-chat pass needs to know when it happened (`sinceLastForget`), and nobody is shown it.
- `agents:deleted`: delete the agent's notes, its key, the snapshots that belong to it, and its folder of `/memory` files, which nothing removed before. What fails is tried again by the next sweep of the same host; a restart forgets it, and the runbook says what to remove by hand. A delete is never inferred from an id missing in the agent list. Validate the payload like the stores do. Never throws. An agent deleted while the sweep is at it leaves nothing either: the sweep remembers which were deleted meanwhile and cleans up again after its turn with that one, instead of making the delete wait.
- Logs: `memory_forgotten_erased` (info: `agentId`, `erased`, `notes`, and `waiting`: how many due ones stay for now), `memory_erase_failed` (error: `agentId`, `stage`, error name only), `memory_erase_sweep` (info: the report).

Before the first note is ever written (from Task 3's review, in `forgotten-notes.ts` unless named):
- `toNote`: a field that is there with the wrong type makes the note unreadable (skipped and counted), also an optional one: `slot`, `overSlot`, `neverRight`, `valueWords`, `ownerUserId`, `claim.about`. Dropped silently, a claim would match anybody.
- `deleteNotes`: list, keep the keys that start with the prefix exactly, delete each by key, then the agent's key. A store may match a prefix without regard to case, and these notes can't be made again. Snapshots are matched by the `agentId` inside them. A test for each with a store that ignores case.
- The comment on `makeKey` says that it is safe on one host only, and the list in `deploy/charts/ax-next/templates/_helpers.tpl` (`validateHostReplicas`) names it with the sweep.
- `observer.ts`: one test for rows that can't be read while notes can (the notes still count), one for the whole read failing after the first (nothing is closed, the error is reported).
- `note-tool.ts`: `if (wasNeverRight(note, erased))` is enough; the two conditions before it are always true there.

Copy, in `memory-copy.ts`:
- `MEMORY_FORGET_HELPER`: `This memory will be removed from active results. It stays in History for 30 days, then it's erased for good. Past conversations do not change.`
- `MEMORY_FORGET_HELPER_TEAM`: `This memory will be removed from active results for the team. It stays in History for 30 days, then it's erased for good. Past conversations do not change.`

Runbook, one short page in the project's voice, no jokes: what is erased and when, that memories forgotten before the release get 30 days from it, what stays (the chats themselves, including what the agent looked up in them; database backups until they expire), what the notes are and that someone with both the database and `AX_CREDENTIALS_KEY` could still guess common words, and the log lines to look for. Also what a lost or changed `AX_CREDENTIALS_KEY` does to an agent that has notes: the pass after a chat can learn forgotten things again, the agent saves no notes of its own, and nothing more is erased, while what a person asks for still works. So whoever changes the key encrypts the values under `memory:forgotten-key:` again as well, and when the old key is gone, deletes those and the ones under `memory:forgotten:`. The comment on changing the key in `deploy/charts/ax-next/templates/hook-secret.yaml` gets a line pointing here.

- [ ] **Step 1: Write the failing tests,** against the real sqlite store and the in-memory storage harness:
  - `erases what was forgotten 31 days ago and leaves what was forgotten 29 days ago`: rows, receipts, changes. Then search every stored byte (facts database, key-value rows) for the value: not there.
  - `gives older ones 30 days from the first sweep`: forgotten a year ago; the first sweep erases nothing; one at +29 days nothing; one at +31 days erases it.
  - `Undo still works on day 29, and does nothing once it is erased`: `memory:unforget` answers `restored: []`.
  - `takes the older copies along`, and `leaves the one saved again on purpose`.
  - `a stop at any step is finished by the next sweep`: make each of the calls in steps 3 to 5 throw once, one test each; after a second sweep the text is nowhere, and a pass doesn't learn it again.
  - `Undo during the sweep wins`: reinstate the row between steps 4 and 5; it is open afterwards, with no note, and a pass can learn it.
  - `one agent's failure doesn't stop the others`, `a deleted agent leaves no note, key or snapshot`, also when it is deleted while the sweep is at it, `does nothing without the hooks it needs`.
  - `a chat goes on after its forgotten memory was erased`: the pass still skips the turns before the Forget.
  - `readMemoryChanges shows no erased change`.
- [ ] **Step 2: Run them.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter @ax/memory test` and channel-web's memory tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(memory): forgotten memories are erased for good after 30 days`

### Task 5: The whole thing, on the real assembly

Model: standard.

**Files:**
- Modify: `packages/memory/src/erase.ts`, `exporter.ts`, `export-volume.ts`, `export-render.ts`, `snapshots.ts` and their tests; `docs/runbooks/forgotten-memories.md`
- Modify: `presets/memory/src/__tests__/canary.test.ts`, any manifest or boot-graph list that names the hooks
- Create: `.claude/memory/decisions/2026-12-29-erase-forgotten.md`

Production and the kind cluster run the memory preset, which keeps memories in the SQLite store. Nothing calls the Postgres twin's hooks today; the shared contract covers it.

- [ ] **Step 1: Four small things from Task 4's review,** each with a test that fails first. One commit.
  - The clearing of the files, the second reading and the erase happen in one turn of that agent's files, so no export can read before the erase and write after the clearing. `ExportFiles.removeHolding(agentId, values)` becomes `clearing<T>(agentId, values, then: () => Promise<T>): Promise<T>`: it deletes the files, runs `then`, and only then lets the turn go. Without an export configured, `then` just runs. The stages stay `files`, `recheck`, `erase`, `take-notes-back`. Test: an export asked for during the second reading starts after the erase.
  - `holdsValue(text, value)` becomes `holdsAny(text, values)`: each value is escaped once, each file split once, and the cost no longer grows with values times lines. The same answers as before on random lines and values (keep the old function in the test to compare). 3,000 values in an 800 KB file take well under a second.
  - `snapshots.ts` parses each stored snapshot once per sweep and groups them by agent, instead of parsing all of them again for each agent. The second read, in the writers' queue, stays. Test: with three agents due, a stored snapshot is parsed once for the listing.
  - The test for older copies puts the copy, written in another case, in a file of its own (another month), so that it fails when only the noted rows' values are passed on.
- [ ] **Step 2: Runbook,** two lines under "If cleaning up after a deleted agent fails": an agent deleted before this release keeps its folder and its snapshots, and nothing looks at them again; and a host that dies in the middle of the clean-up logs nothing.
- [ ] **Step 3: Canary tests** on the memory preset's real assembly, beside `"forget that" in a chat …`. The plugin's own timer starts the sweep (catch the callback it gives `setTimeout` for its first run while the preset boots), and only `Date` is faked. No new setting in the preset for the test.
  - Remember two memories over the real route, with a chat whose reply used one of them; forget that one. First sweep on day 0, a sweep on day 29: nothing erased, Undo is still offered. Sweep on day 31: the value is in no row, no stored key, no byte of the SQLite file and its `-wal`, and no `/memory` file. History, a search and a new chat don't have it. The reply's "memories used" and its "Forgotten" line don't either. The other memory is still in all of them.
  - After the erase, a chat mentions the value again and is learned from: it isn't saved. Asked to remember it, the agent saves it.
  - Forget and Undo inside the 30 days, then a sweep on day 40: the memory is still there, no note.
  - Delete an agent with the real `agents:delete`: none of its notes, key, receipts, changes or files are left, and another agent's are.
  - The preset without the export volume sweeps too. The k8s preset without `@ax/memory` still boots (its existing tests).
- [ ] **Step 4: Run the full gate:** `pnpm build`, `pnpm lint`, `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`.
- [ ] **Step 5: Write the decisions shard,** with the accepted limits.
- [ ] **Step 6 (the controller): Walk it in the browser** on the kind cluster (`k8s-acceptance-loop`, `--context kind-ax-next-dev` on every command), with two made-up people: forget one memory, move its date and `memory:erase-since` back in the test database, restart the host, wait for the sweep. Then History, the search, the reply's "memories used" and "Forgotten", the files, the database, and a new chat that mentions it. Undo on another one that is still inside its 30 days. Remove the test people. Ask first.
- [ ] **Step 7 (the controller): `security-checklist`,** and a whole-branch review. Then ask before pushing.

### Task 6: What the final review found

Model: most capable. One commit per part.

**Files:**
- Modify: `packages/memory/src/twins.ts`, `erase.ts`, `export-render.ts`, `plugin.ts` (comments) and their tests; `packages/session-postgres/src/{store,plugin,migrations}.ts` and its tests; `presets/memory/src/__tests__/canary.test.ts`; the runbook; the decisions shard

- [ ] **Step 1: Only what was forgotten.** "peanuts" is forgotten and "peanuts, shellfish" stays, on purpose. Fixed weeks later, the earlier "peanuts, shellfish" must not go with the old Forget. In `copiesOf`, so the export follows the same rule: a row goes along only when it was already over at the Forget, in a slot or not, also when it says the very same. (An undone Fix looks like a Forget, so even then nobody may have forgotten it.) Over since: its closer's `recordedAt`; without a closer, or when that is no longer there, its own `until`. In a slot the store links a row to a newer closer when the old one is marked never right, so there it was over as well when another row of that slot had ended it by then, by the store's own rules. Of two that are the same in moment, date and rank, as from one chat pass, the one marked never right since had ended the other. One that is forgotten by now counts only when what closed the row had been saved before that: otherwise the row came back in between. What memory hides as never right goes along whenever it was saved.
- [ ] **Step 2: The words also sit in the session rows.** What an agent is told when a session starts, memory included, is stored in `session_postgres_v2_session_agent.agent_config_json` and kept until the agent is deleted. A runner reads it once, when it starts, and lives 6 hours at most by default. So `@ax/session-postgres` empties that text (`systemPromptAugment` becomes `''`, `systemPromptBootstrapAugment` goes) in every row older than 7 days, ended or not, at start and then daily. By age and not when a session ends: after a crash or a restart some are never marked as ended. A memory is erased 30 days after its Forget, and no session started after a Forget has it, so by then no row does. No hook changes.
- [ ] **Step 3: The catch-all, in the canary.** After the sweep, search every table of the test database for the erased value, not only the ones we thought of. Only the tables of the chat itself may hold it.
- [ ] **Step 4: Small ones:** a pair of values costs the same however many commas they have; a sweep that can't erase says so each time; a runbook paragraph on going back to the previous release; the put-off test and comment points.

## Boundary review

- **`memory:facts:erase`**: another store could implement it as a delete call to a remote service, or by dropping an encryption key. Fields: `ids`, `erased`; none leaks. No subscriber. Not an IPC action, and never becomes one: a sandbox can't reach it.
- **`memory:facts:scan` rows gain `ownerUserId`**: the same field `record` takes and `scan` filters on, so any store has it.
- **`memory:facts:scan` gains `retracted`**: any store that keeps history knows it. A store that ignored it would return more rows, and the callers check `isForgotten` and `isRetracted` themselves.

## Accepted limits

1. What the agent looked up in a chat stays in that chat, as part of it.
2. Postgres keeps deleted rows on disk until it vacuums, and backups until they expire.
3. An old value can still open again in one rare case: a chat dates two things before a value that was later corrected by the person and erased, and then the newer of the two is forgotten. The end the erased row had set is lost with it.
4. In the chat that asked to forget, the looser "any order" comparison stops after 30 days. The ordinary check goes on.
5. Finding the snapshots reads all of them at once, on days when something is erased.
6. A Forget waits past its 30 days, hidden, when erasing it and its copies would bring a value back: mostly because of an open row with that value, which memory hides, and then until that row is closed. It takes a Forget from before #1366, a row added later by a shared channel or a pass that couldn't read the store, or a Forget that opens an older row again which memory hides. Very rarely it waits for good: when the hidden row was replaced, and is in another slot than the Forget. The sweep logs how many wait.
7. On an agent only one person uses, a shared channel can learn a value again that was forgotten in private, because it can't see that Forget. That is so today. An older shared copy of the value may have hidden it, and then only until the erase.
8. When a value was saved again on purpose after its Forget, the erase also deletes the up-to-date `/memory` files that show it. They come back with the next change or session; a session open at that moment misses them until then.
9. The host remembers a deleted agent's failed clean-up only while it runs. The runbook says what to remove by hand.
10. An earlier version that had already been replaced at the Forget goes along, in a slot or not. The rows can't always say so, and then one old line of history goes, or a forgotten one stays or shows for a while. Never anything in use:
    - "peanuts, shellfish" was replaced by "peanuts, shellfish, eggs", and later "peanuts" is forgotten: the list in use stays, the old line goes. It can't be told from an earlier wording of what was forgotten.
    - After the Forget, an Undo brought back an old one, or what had replaced it, and then that was replaced again or marked never right: the old line goes, although nobody forgot it, and with it the Undo of what replaced it, also a recent one.
    - An undone Fix looks like a Forget: an old copy of its value goes, although nobody forgot it. With it goes the Undo of the Fix that had replaced that copy, a Fix over 30 days old.
    - What had ended an old one was never right, but the correction ranks lower than the old one: that is in use again, and goes once it is replaced. The Undo that goes with it can be a recent one. It takes a save dated in the past, which no page sends, or a chat note dated ahead.
    - The row that had ended a copy is erased too: only the copy's own end is left to go by. With odd dates, or a second Forget that is still waiting, its line can stay, come back or go.
    - A shared agent goes back to "Just me": `/memory` can show a forgotten line until its erase, because the export then reads the owner's memories only.
11. For up to 7 days after a Forget, the text a session was started with still has the words, in the database. Nobody is shown it, and it is gone well before the erase.
