/**
 * What memory SAYS — in one place, for every surface that shows or corrects it.
 *
 * Correcting a memory shows up in three places: the Memory pages, the "What I
 * learned in this chat" block in the agent rail, and the "Memories used" list
 * under an answer. If each of them picked its own words, a person would meet
 * "Edit" in one, "That's wrong" in another and "Undo" as a row button in a
 * third — three vocabularies for two operations — and would reasonably wonder
 * whether they do three different things. So the words live here and the
 * components render them. `decision-copy.ts` does the same job for decisions;
 * this is its sibling.
 *
 * THE VOCABULARY, which is small on purpose:
 *
 *   - **Fix** is the only row verb, where a row can't be pressed itself. "Edit"
 *     is gone: it names the mechanism (change the text), where Fix names the
 *     reason a person is here (the memory is wrong). **Forget** is in the
 *     dialog it opens.
 *   - **Undo** is never a row verb. It exists only on a receipt for something
 *     that just happened, and only for `UNDO_WINDOW_MS` — the same ten seconds
 *     an approval gets, so the app has one idea of "just happened". There are
 *     two exceptions. A change the AGENT made because it was asked to: its reply
 *     stays in the chat, and so does its Undo, for as long as it can be undone.
 *     And the Memory pages, where a change stands on its own line, with its Undo,
 *     until the next one or until the person leaves.
 *
 * Every string is a constant or a function of the row, never a sentence built
 * by string surgery out of another sentence. A test scans the components, so a
 * string from here cannot quietly move back inline.
 */
import { UNDO_WINDOW_MS, type FactMemoryStatement, type MemoryChanged } from '@/lib/workspace-types';

// ── The row verb ─────────────────────────────────────────────────────────────

export const MEMORY_FIX = 'Fix';

/** Each row button's accessible name carries the memory it acts on. */
export function memoryFixLabel(subject: string): string {
  return `${MEMORY_FIX}: ${subject}`;
}

/** Said once a Fix has been saved. */
export const MEMORY_UPDATED = 'Updated.';

// ── The one dialog, "Is this right?" ─────────────────────────────────────────

export const MEMORY_DIALOG_TITLE = 'Is this right?';
export const MEMORY_FIX_SAVE = 'Save';
export function memoryDialogField(agentName: string): string {
  return `What ${agentName} should remember`;
}
/** Trying again can help. After the three below it can't. */
export const MEMORY_SAVE_FAILED = 'We couldn’t save this. Your words are still here.';
export const MEMORY_SAVE_CHANGED =
  'This memory has changed in the meantime, so we couldn’t save this. Copy your words, then reload the page to see what’s there now.';
export const MEMORY_SAVE_NOT_YOURS =
  'We couldn’t save this. You may not be able to change this memory any more. Copy your words, then reload the page to see what’s there now.';
export const MEMORY_SAVE_UNSTORABLE =
  'We couldn’t save this. It’s too long, or it has a character we can’t store. Your words are still here.';

export const MEMORY_FORGET_THIS = 'Forget this';
/** Everything about one thing. Its name is as long as somebody made it: the button shows some, a screen reader says it all. */
export function memoryForgetThing(name: string): string {
  return `Forget all of “${name}”`;
}
export const MEMORY_FORGET_THIS_FAILED = 'We couldn’t forget this. Try again.';
export const MEMORY_FORGET_THIS_CHANGED =
  'This memory has changed in the meantime, so we couldn’t forget it. Reload the page to see what’s there now.';
export const MEMORY_FORGET_THIS_NOT_YOURS =
  'We couldn’t forget this. You may not be able to change this memory any more. Reload the page to see what’s there now.';

/** How a memory got here, before its date. A person may have typed it, or asked for it in a chat. */
export function memoryOrigin({ savedBy }: Pick<FactMemoryStatement, 'savedBy'>): string {
  return savedBy === 'person' ? 'Saved by a person' : 'From a chat';
}
/** Over the memories behind what a page says. Some were saved by a person, and on a shared agent some come from somebody else's chat. */
export const MEMORY_BASED_ON = 'What this is based on';

// ── The receipt ──────────────────────────────────────────────────────────────

/** What the receipt leads with once a memory has been forgotten. */
export const MEMORY_FORGOTTEN = 'Forgotten';
export const MEMORY_UNDO = 'Undo';

/** The time left, beside the receipt's button: as it is shown, and in words for a screen reader that comes to it. */
export function memoryUndoTime(secondsLeft: number): { shown: string; spoken: string } {
  return { shown: `${secondsLeft}s`, spoken: `${secondsLeft} ${secondsLeft === 1 ? 'second' : 'seconds'} left` };
}

/**
 * The receipt button's accessible name: the word on it, and what it undoes.
 */
export function memoryUndoLabel(subject: string): string {
  return `${MEMORY_UNDO} forgetting: ${subject}`;
}

/** Undo worked: the memory is in effect again. */
export const MEMORY_RESTORED = 'Remembered again.';

/**
 * Undo did not work. The first clause is the fact a person needs — nothing
 * came back — so they are not left thinking it did.
 */
export const MEMORY_UNDO_FAILED =
  'We could not bring that memory back, so it is still forgotten.';
export const MEMORY_UNDO_RETRY = 'Try again';

/**
 * The Fix receipt's Undo button, named by the new value it takes back
 * (TASK-634). The time left stands beside the button and isn't in its name, like the Forget one's.
 */
export function memoryUndoFixLabel(subject: string): string {
  return `${MEMORY_UNDO} fix: ${subject}`;
}

/** Undoing a Fix worked: the version from before the fix is in effect again. */
export const MEMORY_FIX_UNDONE = 'Fix undone. The earlier version is back.';

/**
 * Undoing a Fix did not work. Leads with what is still true — the new value
 * is still the one in effect — so nobody thinks the old one came back.
 */
export const MEMORY_FIX_UNDO_FAILED =
  'We could not undo that fix, so the new version is still in place.';

/**
 * Whole seconds of Undo left on a receipt that started at `since`, or 0 once
 * the offer is over. The same window `ApprovalCard` counts down. Clamped to
 * the window: a clock read from before `since` must not promise "73s".
 */
export function memoryUndoSecondsLeft(since: number, now: number = Date.now()): number {
  const left = Math.min(UNDO_WINDOW_MS, UNDO_WINDOW_MS - (now - since));
  return left <= 0 ? 0 : Math.ceil(left / 1000);
}

// ── Who can be told ──────────────────────────────────────────────────────────

/**
 * TASK-1203 — said under a team agent's composer. Names no team (TASK-1209):
 * anyone who talks to the agent can be told what it remembers.
 */
export function memorySharedWith(agentName: string): string {
  return `${agentName}'s memory is shared with anyone who talks to ${agentName}.`;
}
// ── "Memories used", under an answer (TASK-628) ─────────────────────────────

/**
 * The icon under an answer, the list it opens, and the list's title. It holds
 * only the retrieved evidence selected with `memory_use` for THAT answer — not
 * everything the agent remembers, and not what it might have looked at. A row
 * that has been closed since says how, in words that match what happened to it:
 *
 *   - `retracted` — someone told the agent it was never right: Fixed.
 *   - `replaced` — a newer version replaced it. That is a person's fix OR a
 *     later chat learning something new, and the list cannot honestly tell
 *     the two apart, so it says "Updated", not "Fixed".
 *   - `forgotten` — someone forgot it.
 */
export const MEMORIES_USED = 'Memories used';

/** Where a used memory came from. Extracted rows carry no `savedBy`. */
export function memoryUsedSource(row: FactMemoryStatement): string {
  if (row.savedBy === 'person') return 'Saved by a person';
  if (row.savedBy === 'agent') return 'Noted by the agent';
  return 'From a chat';
}

/** "Saved by a person · Sep 1, 2026"; just the source when there is no date. */
export function memoryUsedDetail(row: FactMemoryStatement, date: string): string {
  const source = memoryUsedSource(row);
  return date === '' ? source : `${source} · ${date}`;
}

export type MemoryUsedSinceKind = 'replaced' | 'forgotten' | 'retracted';

export const MEMORY_USED_SINCE: Readonly<Record<MemoryUsedSinceKind, string>> = {
  replaced: 'Updated since this answer',
  retracted: 'Fixed since this answer',
  forgotten: 'Forgotten since this answer',
};

// ── What a reply changed because it was asked to, under that reply ──────────

/**
 * The one word beside the reply's brain, for changes a person asked for: what
 * still holds of them, or that nothing does.
 */
export type ReplyMemoryWord = 'Updated' | 'Forgotten' | 'Undone';

export function replyMemoryWord(changes: readonly MemoryChanged[]): ReplyMemoryWord | undefined {
  if (changes.length === 0) return undefined;
  const left = changes.filter((c) => c.undone !== true);
  if (left.length === 0) return 'Undone';
  return left.every((c) => c.kind === 'forgot') ? 'Forgotten' : 'Updated';
}

/** The name of the button with that word on it, and of what it opens. */
export const REPLY_MEMORY_LABEL: Readonly<Record<ReplyMemoryWord, string>> = {
  Updated: 'Memory updated',
  Forgotten: 'Memory forgotten',
  Undone: 'Memory undone',
};

/**
 * A line, or the words before and after the agent's name in it. A person typed
 * that name, so on the page it stands apart from ours (`bdi`).
 */
export type AgentLine = string | readonly [before: string, after: string];

/** The line as one string: for a toast, or a screen reader. */
export function agentLineText(line: AgentLine, agentName: string): string {
  return typeof line === 'string' ? line : line.join(agentName);
}

/** What comes before the memory, in words. */
export const MEMORY_CHANGE_INTRO: Readonly<Record<MemoryChanged['kind'], AgentLine>> = {
  forgot: ['', ' forgot'],
  fixed: ['', ' now remembers'],
  saved: ['', ' now remembers'],
};

export const MEMORY_CHANGE_UNDONE: Readonly<Record<MemoryChanged['kind'], AgentLine>> = {
  forgot: ['', ' remembers this again.'],
  fixed: 'Changed back.',
  saved: 'Changed back.',
};

/** Like the receipt's: what is still true. */
export const MEMORY_CHANGE_UNDO_FAILED: Readonly<Record<MemoryChanged['kind'], AgentLine>> = {
  forgot: MEMORY_UNDO_FAILED,
  fixed: MEMORY_FIX_UNDO_FAILED,
  saved: ['We could not undo that, so ', ' still remembers it.'],
};

/** It forgot several, and not all of them came back. */
export const MEMORY_CHANGE_UNDO_PARTLY: AgentLine = ['', ' remembers some of this again, but we could not bring back the rest.'];

/** There was nothing of this change left to undo: the memory was fixed or forgotten since, or it is gone. */
export const MEMORY_CHANGE_LEFT_AS_IS = 'This changed again since, so we left it as it is.';

/** The chat couldn't be read after an Undo, or what it says of the change isn't what the Undo answered. */
export const MEMORY_CHANGE_UNCHECKED = 'We couldn’t check whether that worked.';

/** Which of a reply's changes its Undo is for. */
export function memoryChangeUndoLabel({ kind, before, after }: MemoryChanged): string {
  if (kind === 'forgot') return memoryUndoLabel(before.map((row) => row.value).join(', '));
  const value = after?.value ?? '';
  return kind === 'fixed' ? memoryUndoFixLabel(value) : `${MEMORY_UNDO} saving: ${value}`;
}

// ── "What I learned in this chat" — the rail block (TASK-627) ───────────────

export function learnedHelper(agentName: string, canChange: boolean): string {
  return `What ${agentName} picked up in this chat.${canChange ? ' Something off? Fix it.' : ''}`;
}

export const LEARNED_TITLE = 'Learned in this chat';

/** The header badge while rows the person has not seen are listed. */
export function learnedNewBadge(count: number): string {
  return `${count} new`;
}

/** The chat header's Memory toggle, named while there are unseen rows. */
export function learnedToggleLabel(count: number): string {
  return `Memory, ${count} new ${count === 1 ? 'memory' : 'memories'}`;
}

/** Said once per batch to a screen reader, politely. */
export function learnedAnnouncement(count: number): string {
  return `Learned ${count} ${count === 1 ? 'thing' : 'things'} from this chat.`;
}

export const LEARNED_EARLIER = 'Earlier in this chat';
/*
  Where a row came from, by who said it (TASK-642). The block speaks as the
  agent ("What I learned…"), so its own turn is "my reply". A fact about the
  person can come from either side — the agent's reply often repeats it back —
  so this is chosen by the SOURCE TURN's speaker, never by the fact's subject.
*/
export const LEARNED_FROM_YOUR_MESSAGE = 'from your message';
export const LEARNED_FROM_MY_REPLY = 'from my reply';

export function learnedSourceText(speaker: 'person' | 'agent'): string {
  return speaker === 'person' ? LEARNED_FROM_YOUR_MESSAGE : LEARNED_FROM_MY_REPLY;
}

/**
 * The source link's accessible name: the visible words first (so voice
 * control can say what it sees), then which message — every row's link would
 * otherwise sound the same.
 */
export function learnedSourceLabel(speaker: 'person' | 'agent', excerpt: string): string {
  const text = learnedSourceText(speaker);
  return excerpt === '' ? text : `${text}: “${excerpt}”`;
}

export function learnedMore(count: number): string {
  return `+${count} more from this chat`;
}
export const LEARNED_SEE_ALL = 'See all memory';

/** Before the first read lands. Not one of the six: it is gone in a moment. */
export const LEARNED_LOADING = 'Checking what I’ve picked up from this chat…';

// The six states. Each one says which state it is: an empty list is a claim.
export const LEARNED_NOTHING_NEW = 'Nothing new to remember from this chat yet.';
export const LEARNED_EXTRACTING = 'Reading over your last few messages…';
export const LEARNED_PAUSED =
  "Memory's paused, so I'm not saving anything from this chat right now. An admin can switch it back on under Admin → AI model keys.";
export const LEARNED_PAUSED_ACTION = 'Fix this';
/**
 * No "retry now" button: nothing can retry a pass on demand yet, and the next
 * pass re-reads the same messages on its own (TASK-626's held cursor). A
 * button here would promise something no route does.
 */
export const LEARNED_SAVE_FAILED =
  "I couldn't save anything from your last few messages. Nothing's lost — I'll try again on my own in a little while.";
export const LEARNED_READ_FAILED =
  "I can't show what I've learned here just now. That means unknown, not empty.";
export const LEARNED_READ_FAILED_ACTION = 'Try again';
export const LEARNED_NOT_ENABLED =
  "This workspace doesn't keep memory yet. Ask your workspace admin about switching it on.";
// Compact rail summaries; full explanations and recovery actions stay inside.
export const LEARNED_STATUS_LOADING = 'Checking memory…';
export const LEARNED_STATUS_READING = 'Reading this chat…';
export const LEARNED_STATUS_PAUSED = 'Memory is paused';
export const LEARNED_STATUS_SAVE_FAILED = "Couldn't save memory";
export const LEARNED_STATUS_READ_FAILED = "Couldn't read memory";

// ── The Memory pages: by topic, and by thing ─────────────────────────────────

export const MEMORY_PAGE_TITLE = 'Memory';
export function memoryReading(agentName: string): string {
  return `Reading what ${agentName} remembers`;
}
export const MEMORY_NOT_READ = 'We could not read these memories.';

export const MEMORY_NOTHING_YET = 'Nothing yet';
export function memoryNothingYetHelper(agentName: string): string {
  return `${agentName} picks things up as you talk. You can also just say “remember this”.`;
}

/** With somebody else's agent, who can change what it remembers. `owner`: their name, if it is known. */
export function memorySharedBy(agentName: string, canChange: boolean, owner: string | null): string {
  const shared = `Shared by everyone who uses ${agentName}.`;
  if (canChange) return shared;
  return owner === null ? `${shared} Only its owners can change it.` : `${shared} ${owner} can change it.`;
}
export function memoryPaused(agentName: string): string {
  return `${agentName} isn’t remembering anything new right now. An admin can switch it back on under Admin → AI model keys. What’s here still works.`;
}

// Why there are no topics.
export function memorySorting(agentName: string): string {
  return `${agentName} is sorting what it remembers. The first time takes a few minutes. Search already finds everything.`;
}
export function memoryCantSort(agentName: string): string {
  return `${agentName} can’t sort what it remembers right now. Search still finds everything.`;
}
export function memoryNotSorted(agentName: string): string {
  return `${agentName} hasn’t sorted what it remembers yet. Search already finds everything.`;
}
/** Everything there is was left out on purpose. Not why: that would say what it is about. */
export function memoryNothingToShow(agentName: string): string {
  return `Nothing to show here. Search finds everything ${agentName} remembers.`;
}
/** Beside the topics. */
export function memoryStillUnsorted(count: number): string {
  return count === 1 ? '1 memory isn’t sorted yet. Search finds it.' : `${count} memories aren’t sorted yet. Search finds them.`;
}

export const MEMORY_TOPICS = 'Topics';
export const MEMORY_LEFT_OUT =
  'Drafts, reminders and personal details like health or pay aren’t listed here, but search finds them.';
export function memoryJustTell(agentName: string): string {
  return `To add or change something, just tell ${agentName}.`;
}
export function memoryAll(agentName: string): string {
  return `What ${agentName} remembers`;
}
export function memoryMore(count: number): string {
  return `${count} more`;
}
export function memoryMoreAbout(thing: string): string {
  return `More about ${thing}`;
}
export function memoryTold(agentName: string): string {
  return `What ${agentName} told you`;
}
/** Under a topic's name: nothing else shows on a phone that a line can be pressed. */
export const MEMORY_PRESS_TO_FIX = 'Something off? Press it to fix it.';
export const MEMORY_FINISHED = 'Finished';
export function memoryNothingHere(agentName: string): string {
  return `${agentName} doesn’t remember anything here now.`;
}

export function memorySearchLabel(agentName: string): string {
  return `Search everything ${agentName} remembers`;
}
/** In the empty field. Without the agent's name, which can be too long for it on a phone. */
export const MEMORY_SEARCH_HINT = 'Search memory';
export const MEMORY_SEARCH = 'Search';
export const MEMORY_SEARCHING = 'Searching';
export const MEMORY_FOUND = 'Found';
/** What a screen reader hears once a search has answered. */
export function memoryFoundCount(count: number): string {
  if (count === 0) return 'Nothing found';
  return count === 1 ? '1 memory found' : `${count} memories found`;
}
export function memoryNotFound(agentName: string, query: string): string {
  return `${agentName} doesn’t remember anything about “${query}”.`;
}
export const MEMORY_SEARCH_DEGRADED = 'Some search features are unavailable. Results may be incomplete.';

/** What a forgotten line says in its place. */
export const MEMORY_LINE_FORGOTTEN = 'Forgotten.';
/** The same for everything about one thing. It's the name that is looked for, so that is what this promises. */
export function memoryThingForgotten(agentName: string, name: string): string {
  return `${MEMORY_LINE_FORGOTTEN} ${agentName} won’t remember anything new that mentions “${name}” unless you ask.`;
}
export const MEMORY_NOT_BROUGHT_BACK = 'We couldn’t bring it back. Try again.';

export const MEMORY_RECENTLY_FORGOTTEN = 'Recently forgotten';
/** No row says how long is left: that can't be promised for each one. */
export function memoryRecentlyForgottenHelper(agentName: string): string {
  return `${agentName} no longer uses these. They’re deleted for good after 30 days. The chats they came from stay.`;
}
export function memoryEverythingAbout(thing: string): string {
  return `Everything about “${thing}”`;
}
export const MEMORY_WITHOUT_WORDS = 'A memory that wasn’t on this page';
