/**
 * A stored memory as a person reads it: the words we stored, tidied, and no model asked.
 *
 * It answers with text, to be drawn as text. A value came out of a conversation, can be 8,192 characters long, and is read
 * again at every draw, so every pattern here is anchored and has one way to match.
 */

/** What "User ___" becomes after "You". Any other word leaves the memory as it was stored: "User stories live in Orbit". */
const YOURS = new Map(
  Object.entries({
    is: 'are', has: 'have', was: 'were', does: 'do', goes: 'go',
    "isn't": 'aren’t', "hasn't": 'haven’t', "wasn't": 'weren’t', "doesn't": 'don’t',
    prefers: 'prefer', wants: 'want', likes: 'like', works: 'work', lives: 'live', uses: 'use', knows: 'know', thinks: 'think',
    said: 'said', told: 'told', asked: 'asked', had: 'had', went: 'went', got: 'got', made: 'made', decided: 'decided', wanted: 'wanted',
  }),
);
/** A capital, or "the": "user is a table name" is about a table. */
const USER = /^(?:User|[Tt]he user)(?=['’\s])/;
const YOU = /^Your?\b/;
/** The agent's own rows, as the server's `isAgentSubject` knows them. */
const AGENT = /^(?:the )?(?:ai )?(?:assistant|agent)$/i;
/** `user:<id>`: a person, whose id is nobody's to read. */
const PERSON = /^user(?::|$)/;
/** Long enough to read on its own, with no label of its own in the way. */
const SENTENCE = /^\p{Lu}[^:]{20}/u;

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const words = (s: string): string => s.replace(/_/g, ' ');

/** "The user has a dog" reads "You have a dog", to the one it is about. */
function toYou(value: string): string {
  const user = USER.exec(value)?.[0];
  if (user === undefined) return value;
  const rest = value.slice(user.length);
  if (/^['’]s\s+\S/.test(rest)) return `Your${rest.slice(2)}`;
  const verb = /^\s([a-z]+(?:['’]t)?)(?![^\s.,;!?])/.exec(rest)?.[1];
  const yours = verb === undefined ? undefined : YOURS.get(verb.replace('’', "'"));
  return yours === undefined ? value : `You ${yours}${rest.slice(1 + verb!.length)}`;
}

function startsWith(value: string, subject: string): boolean {
  return value.slice(0, subject.length).toLowerCase() === subject.toLowerCase() && !/^[\p{L}\p{N}]/u.test(value.slice(subject.length, subject.length + 2));
}

/**
 * One memory in words: "Lives in: Boston", "You prefer short answers.", "Priya prefers: craft beer".
 *
 * What stands before a colon is only ever the memory's own subject and relation. Somebody who corrects it may leave that
 * where it is, and the server takes exactly those words off again (`withoutLabel` in `@ax/memory`).
 */
export function memoryText(row: { aboutText?: string; about?: string; relation: string; value: string }): string {
  const { aboutText, about = '', value } = row;
  const isPerson = PERSON.test(about);
  const subject = aboutText ?? (isPerson ? '' : words(about));
  const relation = words(row.relation);
  if (AGENT.test(subject)) return upper(value);
  if (subject === '') return `${upper(relation)}: ${value}`;
  if (subject === 'you') {
    const text = toYou(value);
    return text !== value || YOU.test(text) || SENTENCE.test(text) ? upper(text) : `${upper(relation)}: ${text}`;
  }
  // "You" in what another person said is that person.
  if (startsWith(value, subject) || (YOU.test(value) && !isPerson)) return upper(value);
  const isShort = value.trim().split(/\s+/, 5).length < 5;
  return `${upper(subject)}${isShort ? ` ${relation}` : ''}: ${value}`;
}

/** As many whole words as fit, then "…". */
export function clip(text: string, at = 150): string {
  if (text.length <= at) return text;
  const head = text.slice(0, at + 1);
  const whole = /\s/.test(head) ? head.slice(0, head.search(/\s\S*$/)).trimEnd() : '';
  // One word longer than all the room there is: cut it, but not through a character.
  return `${whole !== '' ? whole : text.slice(0, at).replace(/[\uD800-\uDBFF]$/, '')}…`;
}
