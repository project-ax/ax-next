/**
 * What was written in a message box and not sent yet (TASK-393): in each chat of each agent, and on the start page.
 *
 * WHY THIS EXISTS. `AgentView` is `key`ed by `agentId` (TASK-393, fixing a
 * stale-send-continuation bug), so switching agents remounts the whole chat
 * pane, the composer included, and the start page goes whenever somebody looks
 * at anything else. Without this module what they had begun would go with it.
 *
 * WHY BY PLACE. One composer is on screen for every chat of an agent, and the
 * page can change the chat under it. Words typed for one chat must not turn up,
 * ready to send, in another. `null` is the empty new chat: it has no id until
 * its first message is sent, and that empties its draft.
 *
 * WHY A SEPARATE MODULE AND NOT LIFTED INTO `WorkspaceShell`. The shell owns
 * the route and the agents that hang off it (invariant 4 — one source of
 * truth per concept); it has no business also owning what somebody typed and
 * has not sent.
 *
 * LIFETIME. A draft is written as the person types and cleared once it is sent.
 * It is NOT cleared because the composer goes away: that is the whole point of
 * keeping it here. It is only ever in this page's memory, never in the browser's
 * storage. Signing out loads the page again, and so does signing in, so nobody
 * finds what somebody else wrote.
 */
import { useSyncExternalStore } from 'react';
import { withoutSkills, withSkills, type PickedSkill } from './skill-picks';
import type { SendableAttachment, WorkspaceAttachment } from './workspace-attachments';

/** A file of the draft, with its bytes, so that an upload can be tried again without picking it again. */
export interface DraftFile extends WorkspaceAttachment {
  file: File;
}

/** A message that went out and seemed to be lost: all the agent gets, its files, and how to know it if it did arrive. */
export interface Lost {
  text: string;
  attachments: readonly SendableAttachment[];
  /** What was in its chat before it, by id. Not there when the page was behind, and couldn't say. */
  notThis?: ReadonlySet<string> | undefined;
  /** Only when it was to begin a chat: the chats there were already, by id. */
  notIn?: ReadonlySet<string> | undefined;
  /** What it was written as, and in which chat. */
  written?: Written & { chat: string | null };
  /** How many just like it this page has sent there since. That many of those the chat has aren't this one. */
  since?: number;
}

export interface Draft {
  text: string;
  /** When its words were begun ({@link nextMoment}). */
  begun: number;
  /** In the order they were picked. */
  files: readonly DraftFile[];
  /** The skills to use, in the order they were picked. */
  skills: readonly PickedSkill[];
  /** On the start page, the agent that was picked for it. Null: we pick one. */
  forAgent: string | null;
  /** On the start page, that it is on its way: whoever comes back to it then can't send it twice. */
  sending: boolean;
  /** Why it didn't go. */
  problem: string | null;
  /** The messages among these words, each for as long as its own are all there. One can turn out to have arrived. */
  lost: readonly Lost[];
}

/** What a message is made of. */
export type Written = Pick<Draft, 'text' | 'files' | 'skills'>;

let moments = 0;
/** Only to tell which of two texts is older. It has nothing to do with the clock, which can stand still between two. */
export const nextMoment = (): number => ++moments;

/** Where a message is written. */
export type Place = string;
export const START_PAGE: Place = 'start-page';
export const chatPlace = (agentId: string, conversationId: string | null): Place => JSON.stringify([agentId, conversationId]);

const EMPTY: Draft = { text: '', begun: 0, files: [], skills: [], forAgent: null, sending: false, problem: null, lost: [] };
const drafts = new Map<Place, Draft>();
const listeners = new Set<() => void>();

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export function readDraft(place: Place): Draft {
  return drafts.get(place) ?? EMPTY;
}

/** {@link readDraft}, and drawn again when it changes. */
export function useDraft(place: Place): Draft {
  return useSyncExternalStore(subscribe, () => readDraft(place));
}

export function changeDraft(place: Place, change: (draft: Draft) => Partial<Draft>): void {
  const before = readDraft(place);
  const after = { ...before, begun: before.text === '' ? nextMoment() : before.begun, ...change(before) };
  const isEmpty =
    after.text === '' && after.files.length === 0 && after.skills.length === 0 && after.forAgent === null && !after.sending && after.problem === null;
  if (isEmpty) drafts.delete(place);
  else drafts.set(place, after);
  for (const l of listeners) l();
}

/** Changes a file wherever its draft is by now. One that was taken away, or sent, stays gone. */
export function changeFile(id: string, change: Partial<WorkspaceAttachment>): void {
  for (const [place, { files }] of drafts) {
    if (files.some((f) => f.id === id)) {
      changeDraft(place, () => ({ files: files.map((f) => (f.id === id ? { ...f, ...change } : f)) }));
      return;
    }
  }
}

/** Adds a skill to the draft. Never in place of another: the words, the files and the skills that are there stay. */
export function pickSkill(place: Place, skill: PickedSkill): void {
  changeDraft(place, ({ skills }) => ({ skills: withSkills(skills, [skill]), problem: null }));
}

export function dropSkill(place: Place, skill: PickedSkill): void {
  changeDraft(place, ({ skills }) => ({ skills: withoutSkills(skills, [skill]), problem: null }));
}

/** What was sent leaves the draft. What came to it in the meantime stays. */
export function clearSent(place: Place, sent: Written): void {
  changeDraft(place, ({ text, files, skills }) => ({
    text: text === sent.text ? '' : text,
    files: files.filter((f) => !sent.files.some((s) => s.id === f.id)),
    skills: withoutSkills(skills, sent.skills),
    forAgent: null,
    sending: false,
    problem: null,
    lost: [],
  }));
}

/** All the message boxes of an agent that have something in them. */
const boxesOf = (agentId: string): [Place, Draft][] => {
  const itsPlaces = `${JSON.stringify([agentId]).slice(0, -1)},`;
  return [...drafts].filter(([place]) => place.startsWith(itsPlaces));
};

/** Changes what is known of the messages in an agent's boxes that seemed to be lost. */
export function changeLost(agentId: string, change: (lost: Lost) => Lost): void {
  for (const [place, draft] of boxesOf(agentId)) if (draft.lost.length > 0) changeDraft(place, ({ lost }) => ({ lost: lost.map(change) }));
}

/** Words without those of one message among them, as {@link addToDraft} puts them together. */
const without = (words: string, message: string): string =>
  message === '' ? words : `\n\n${words}\n\n`.replace(`\n\n${message}\n\n`, () => '\n\n').slice(2, -2);

/** Whether a message that came back stands among these words as it was sent. Not when somebody has written on in it. */
const isWhole = (words: string, { written }: Lost): boolean =>
  written !== undefined && (written.text === '' || without(words, written.text) !== words);

/**
 * A message that turns out to have arrived leaves whichever box of its agent it is in. What is there besides stays, and
 * so does all of it when somebody has written on in it: then it is theirs to say whether it goes out.
 */
export function dropArrived(agentId: string, hasArrived: (lost: Lost) => boolean): void {
  for (const [place, draft] of boxesOf(agentId)) {
    for (const lost of draft.lost.filter(hasArrived)) {
      if (!isWhole(readDraft(place).text, lost)) continue;
      changeDraft(place, (now) => ({
        text: without(now.text, lost.written?.text ?? ''),
        files: now.files.filter((f) => lost.written?.files.some((s) => s.id === f.id) !== true),
        skills: withoutSkills(now.skills, lost.written?.skills ?? []),
        lost: now.lost.filter((l) => l !== lost),
      }));
    }
  }
}

/** Why a message is still in the box when nobody can say whether it arrived. */
export const maybeArrived = (agentName: string): string => `We couldn’t tell whether that reached ${agentName}. Check its chats before sending again.`;

/** What was typed in this chat so far. `''` if nothing was, or ever was. */
export function getDraft(agentId: string, conversationId: string | null): string {
  return readDraft(chatPlace(agentId, conversationId)).text;
}

/** Record the draft as the person types it. An empty one is forgotten. */
export function setDraft(agentId: string, conversationId: string | null, value: string): void {
  changeDraft(chatPlace(agentId, conversationId), ({ lost }) => ({
    text: value,
    problem: null,
    lost: lost.filter(({ written }) => written !== undefined && written.text !== '' && value.includes(written.text)),
  }));
}

/**
 * A chat that can't have it any more leaves its draft to another, or to a new one (`null`). Together with what is there
 * already, so neither is lost, and whoever wrote it sees it before it goes anywhere.
 */
export function moveDraft(agentId: string, from: string | null, to: string | null): void {
  if (from === to) return;
  const left = readDraft(chatPlace(agentId, from));
  drafts.delete(chatPlace(agentId, from));
  addToDraft(agentId, to, left);
}

/** Puts a message back in a chat's composer, with what is there by now. The older words come first. */
export function addToDraft(agentId: string, conversationId: string | null, back: Written & Pick<Draft, 'begun'> & Partial<Pick<Draft, 'lost'>>): void {
  changeDraft(chatPlace(agentId, conversationId), (there) => {
    const words = [there, back].filter((d) => d.text.trim() !== '').sort((a, b) => a.begun - b.begun);
    return {
      text: words.length === 0 ? there.text : words.map((d) => d.text).join('\n\n'),
      begun: words[0]?.begun ?? there.begun,
      files: [...there.files, ...back.files],
      skills: withSkills(there.skills, back.skills),
      lost: [...there.lost, ...(back.lost ?? [])],
    };
  });
}

/** Test seam — reset between tests. */
export function resetDraftsForTest(): void {
  drafts.clear();
}
